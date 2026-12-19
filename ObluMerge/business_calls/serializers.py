import re
from django.contrib.auth import get_user_model
from rest_framework import serializers
from call_tracking.models import normalize_phone
from call_tracking.serializers import _extract_phone_keys
from .models import BusinessCallLog

User = get_user_model()


def build_business_contact_lookup():
    """
    Build normalized phone & name lookup maps across Customers, Employees, and Assets.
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
    for first_name, last_name, phone in Employee.objects.values_list(
        "first_name", "last_name", "phone"
    ):
        full_name = f"{first_name or ''} {last_name or ''}".strip()
        if not full_name:
            continue
        employee_by_name.setdefault(full_name.lower(), full_name)
        if not phone:
            continue
        exact_keys, tail_keys = _extract_phone_keys(phone)
        for k in exact_keys:
            employee_exact.setdefault(k, full_name)
        for k in tail_keys:
            employee_tail.setdefault(k, full_name)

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


def resolve_business_contact(
    phone_number: str,
    normalized_phone: str = "",
    lookup=None,
    customer_obj=None,
    contact_label: str = "",
):
    if customer_obj is not None and getattr(customer_obj, "name", None):
        return "customer", customer_obj.name.strip()

    if lookup is None:
        lookup = build_business_contact_lookup()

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
        if not clean_label or clean_label.isdigit():
            continue
        if clean_label in lookup["customer_by_name"]:
            return "customer", lookup["customer_by_name"][clean_label]
        if clean_label in lookup["employee_by_name"]:
            return "employee", lookup["employee_by_name"][clean_label]

    return None, None


class BusinessCallItemSerializer(serializers.Serializer):
    phone_number = serializers.CharField(max_length=100)
    call_type = serializers.ChoiceField(choices=BusinessCallLog.CALL_TYPE_CHOICES)
    duration = serializers.IntegerField(min_value=0)
    timestamp = serializers.DateTimeField()
    contact_label = serializers.CharField(
        max_length=150,
        required=False,
        allow_blank=True,
        default="",
    )


class BusinessCallSyncSerializer(serializers.Serializer):
    call_logs = serializers.ListField(
        child=BusinessCallItemSerializer(),
        allow_empty=False,
        max_length=500,
    )


class BusinessCallLogSerializer(serializers.ModelSerializer):
    username = serializers.CharField(source="user.username", read_only=True)
    contact_name = serializers.SerializerMethodField()
    contact_type = serializers.SerializerMethodField()

    class Meta:
        model = BusinessCallLog
        fields = [
            "id",
            "user",
            "username",
            "phone_number",
            "contact_label",
            "call_type",
            "duration",
            "timestamp",
            "synced_at",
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
            lookup = self.context.get("contact_lookup") or build_business_contact_lookup()
            self._contact_lookup = lookup

        resolved = resolve_business_contact(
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
