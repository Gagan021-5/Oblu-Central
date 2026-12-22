"""
Serializers for the Call Tracer API.
"""

import re
from django.contrib.auth import get_user_model
from rest_framework import serializers
from .models import CallLog, CallTrackingProfile, normalize_phone

User = get_user_model()


def _extract_phone_keys(raw_phone: str):
    """Return normalized E.164 key(s) and 10-digit fallback key(s) for a phone string."""
    if not raw_phone:
        return [], []
    exact_keys = []
    tail_keys = []
    for part in re.split(r"[,/;]+", str(raw_phone)):
        part = part.strip()
        if not part:
            continue
        norm = normalize_phone(part)
        if norm:
            exact_keys.append(norm)
        digits = re.sub(r"\D", "", part)
        if len(digits) >= 10:
            tail_keys.append(digits[-10:])
    return exact_keys, tail_keys


def _norm_label(raw: str) -> str:
    return re.sub(r"[\s._-]+", " ", (raw or "").strip().lower()).strip()


def build_contact_lookup():
    """
    Build normalized phone and label -> name maps for Customers and Employees (including assigned SIM/Asset numbers).
    """
    from customer_dashboard.models import Customer
    from hrms.models import Asset, Employee

    customer_exact = {}
    customer_tail = {}
    customer_by_name = {}
    for name, phone in Customer.objects.values_list("name", "phone"):
        clean_name = (name or "").strip()
        if not clean_name:
            continue
        customer_by_name.setdefault(clean_name.lower(), clean_name)
        norm_name = _norm_label(clean_name)
        if norm_name:
            customer_by_name.setdefault(norm_name, clean_name)
        if not phone:
            continue
        exact_keys, tail_keys = _extract_phone_keys(phone)
        for k in exact_keys:
            customer_exact.setdefault(k, clean_name)
        for k in tail_keys:
            customer_tail.setdefault(k, clean_name)

    employee_exact = {}
    employee_tail = {}
    employee_by_name = {}
    for first_name, last_name, phone, username in Employee.objects.values_list(
        "first_name", "last_name", "phone", "user__username"
    ):
        full_name = f"{first_name or ''} {last_name or ''}".strip()
        display_name = full_name or (username or "").strip()
        if not display_name:
            continue
        if full_name:
            employee_by_name.setdefault(full_name.lower(), full_name)
            norm_emp = _norm_label(full_name)
            if norm_emp:
                employee_by_name.setdefault(norm_emp, full_name)
        if username:
            employee_by_name.setdefault(username.strip().lower(), display_name)
            norm_user = _norm_label(username)
            if norm_user:
                employee_by_name.setdefault(norm_user, display_name)
        if not phone:
            continue
        exact_keys, tail_keys = _extract_phone_keys(phone)
        for k in exact_keys:
            employee_exact.setdefault(k, display_name)
        for k in tail_keys:
            employee_tail.setdefault(k, display_name)

    for first_name, last_name, phone_number in (
        Asset.objects.filter(employee__isnull=False)
        .exclude(phone_number__isnull=True)
        .exclude(phone_number="")
        .values_list("employee__first_name", "employee__last_name", "phone_number")
    ):
        full_name = f"{first_name or ''} {last_name or ''}".strip()
        if not full_name:
            continue
        exact_keys, tail_keys = _extract_phone_keys(phone_number)
        for k in exact_keys:
            employee_exact.setdefault(k, full_name)
        for k in tail_keys:
            employee_tail.setdefault(k, full_name)

    return {
        "customer_exact": customer_exact,
        "customer_tail": customer_tail,
        "customer_by_name": customer_by_name,
        "employee_exact": employee_exact,
        "employee_tail": employee_tail,
        "employee_by_name": employee_by_name,
    }


def resolve_contact(
    phone_number: str,
    normalized_phone: str = "",
    lookup=None,
    customer_obj=None,
    contact_label: str = "",
):
    """
    Resolve a call's phone number or contact label to (contact_type, contact_name).
    Priority: Customer -> Employee -> (None, None).
    """
    if customer_obj is not None and getattr(customer_obj, "name", None):
        return "customer", customer_obj.name.strip()

    if lookup is None:
        lookup = build_contact_lookup()

    norm = (normalized_phone or "").strip() or (normalize_phone(phone_number) if phone_number else "")
    digits = re.sub(r"\D", "", norm or phone_number or "")
    tail = digits[-10:] if len(digits) >= 10 else ""

    if norm and norm in lookup["customer_exact"]:
        return "customer", lookup["customer_exact"][norm]
    if tail and tail in lookup["customer_tail"]:
        return "customer", lookup["customer_tail"][tail]

    if norm and norm in lookup["employee_exact"]:
        return "employee", lookup["employee_exact"][norm]
    if tail and tail in lookup["employee_tail"]:
        return "employee", lookup["employee_tail"][tail]

    for raw_label in (contact_label, phone_number):
        clean_label = (raw_label or "").strip().lower()
        norm_label = _norm_label(raw_label)
        if not clean_label or clean_label.isdigit():
            continue
        for candidate in (clean_label, norm_label):
            if not candidate:
                continue
            if candidate in lookup["customer_by_name"]:
                return "customer", lookup["customer_by_name"][candidate]
            if candidate in lookup["employee_by_name"]:
                return "employee", lookup["employee_by_name"][candidate]

    return None, None


def get_role(user):
    """Calculates user role dynamically from RBAC RoleAssignment, groups, designation, or SalesPerson."""
    from access_control.roles import is_admin, is_finance, is_hr, get_salesperson_profile

    emp = getattr(user, "employee_profile", None)
    if emp is not None:
        try:
            for assignment in emp.role_assignments.filter(is_active=True).select_related("role"):
                if assignment.is_currently_valid():
                    return assignment.role.role_key
        except Exception:
            pass

    if is_admin(user):
        return "admin"
    if is_hr(user):
        return "hr"
    if is_finance(user):
        return "accounts_ops"

    group = user.groups.first()
    if group and group.name:
        return group.name.lower()

    if emp is not None and getattr(emp, "designation", None) and emp.designation.title:
        return emp.designation.title.lower().replace(" ", "_")

    sp = get_salesperson_profile(user)
    if sp is not None:
        if getattr(sp, "role", None):
            return sp.role.strip().lower()
        return "asm" if sp.team_members.exists() else "salesperson"

    return "user"


class UserSerializer(serializers.ModelSerializer):
    """Serializer for User details with aggregate call count and latest call time."""

    role = serializers.SerializerMethodField()
    consent_given = serializers.SerializerMethodField()
    total_call_logs = serializers.IntegerField(read_only=True, default=0)
    last_call_timestamp = serializers.DateTimeField(read_only=True, required=False, allow_null=True)

    class Meta:
        model = User
        fields = [
            "id",
            "username",
            "email",
            "role",
            "consent_given",
            "date_joined",
            "last_login",
            "total_call_logs",
            "last_call_timestamp",
        ]
        read_only_fields = ["id", "date_joined", "last_login", "last_call_timestamp"]

    def get_role(self, obj):
        return get_role(obj)

    def _get_profile(self, obj):
        if not hasattr(obj, "_cached_call_profile"):
            try:
                obj._cached_call_profile = obj.call_tracking_profile
            except Exception:
                obj._cached_call_profile = None
        return obj._cached_call_profile

    def get_consent_given(self, obj):
        p = self._get_profile(obj)
        return p.consent_given if p else False



class AdminProfileUpdateSerializer(serializers.Serializer):
    """Allows an admin to update their username, email, and password."""

    username = serializers.CharField(required=False, max_length=150)
    email = serializers.EmailField(required=False)
    password = serializers.CharField(required=False, min_length=8, write_only=True)
    password_confirm = serializers.CharField(required=False, min_length=8, write_only=True)

    def validate(self, attrs):
        if "password" in attrs and attrs["password"]:
            if attrs.get("password") != attrs.get("password_confirm"):
                raise serializers.ValidationError({"password_confirm": "Passwords do not match."})
        return attrs


class CallLogItemSerializer(serializers.Serializer):
    """Validates individual call log entries inside a sync batch."""

    phone_number = serializers.CharField(max_length=100)
    call_type = serializers.ChoiceField(choices=CallLog.CALL_TYPE_CHOICES)
    duration = serializers.IntegerField(min_value=0)
    timestamp = serializers.DateTimeField()
    source = serializers.ChoiceField(
        choices=CallLog.SOURCE_CHOICES,
        required=False,
        default="sim",
    )
    contact_label = serializers.CharField(
        max_length=150,
        required=False,
        allow_blank=True,
        default="",
    )


class CallLogSyncSerializer(serializers.Serializer):
    """Validates a batch of call logs submitted for synchronization."""

    call_logs = serializers.ListField(
        child=CallLogItemSerializer(),
        allow_empty=False,
        max_length=500,
    )


class CallLogSerializer(serializers.ModelSerializer):
    """Full CallLog model serializer for admin list/detail views."""

    username = serializers.CharField(source="user.username", read_only=True)
    audio_url = serializers.SerializerMethodField()
    contact_name = serializers.SerializerMethodField()
    contact_type = serializers.SerializerMethodField()

    class Meta:
        model = CallLog
        fields = [
            "id",
            "user",
            "username",
            "phone_number",
            "call_type",
            "duration",
            "timestamp",
            "synced_at",
            "source",
            "contact_label",
            "audio_url",
            "recording_filename",
            "note",
            "contact_name",
            "contact_type",
        ]
        read_only_fields = ["id", "synced_at", "contact_name", "contact_type"]

    def _resolve_contact_for(self, obj):
        cache = getattr(self, "_resolved_cache", None)
        if cache is None:
            cache = {}
            self._resolved_cache = cache
        if obj.pk in cache:
            return cache[obj.pk]

        lookup = getattr(self, "_contact_lookup", None)
        if lookup is None:
            lookup = self.context.get("contact_lookup") or build_contact_lookup()
            self._contact_lookup = lookup

        resolved = resolve_contact(
            obj.phone_number,
            obj.normalized_phone,
            lookup=lookup,
            customer_obj=getattr(obj, "customer", None),
            contact_label=getattr(obj, "contact_label", ""),
        )
        cache[obj.pk] = resolved
        return resolved

    def get_contact_name(self, obj):
        return self._resolve_contact_for(obj)[1]

    def get_contact_type(self, obj):
        return self._resolve_contact_for(obj)[0]

    def get_audio_url(self, obj):
        if not obj.audio_file:
            return None
        request = self.context.get("request")
        try:
            url = obj.audio_file.url
            if url.startswith("/media/"):
                stream_path = f"/api/call-logs/{obj.id}/audio/"
                return request.build_absolute_uri(stream_path) if request else stream_path
            return request.build_absolute_uri(url) if request else url
        except Exception:
            return None

