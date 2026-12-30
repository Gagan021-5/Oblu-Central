"""
Views for the Call Tracer API.

Consent:
- ConsentView: sets consent_given=True for authenticated employee

Call Log Operations:
- CallLogSyncView: bulk deduplicated sync with ignore_conflicts

Admin Operations (IsAdminRole):
- AdminProfileView: returns admin's own profile
- AdminUserListView: list team employees
- AdminCallLogView: filtered call logs for employees
- AdminStatsView: daily & aggregate stats
"""

import os
import re
from collections import Counter
from datetime import datetime, timedelta
from django.contrib.auth import get_user_model
from django.contrib.auth.decorators import login_required
from django.db.models import Count, Sum, Max, Q
from django.http import FileResponse, Http404, HttpResponse, StreamingHttpResponse
from django.shortcuts import get_object_or_404, render
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from rest_framework import generics, status
from rest_framework.exceptions import PermissionDenied
from rest_framework.pagination import PageNumberPagination
from rest_framework.parsers import FormParser, MultiPartParser
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from .models import CallLog, CallTrackingProfile, normalize_phone
from .permissions import CanAccessCallTracking, IsAdminRole
from access_control.roles import is_admin, get_subordinate_salesperson_ids
from access_control.hierarchy import get_downline_user_ids
from access_control.services import get_user_effective_permissions
from .serializers import (
    CallLogSerializer,  
    CallLogSyncSerializer,
    UserSerializer,
    AdminProfileUpdateSerializer,
    get_role,
    build_contact_lookup,
    resolve_contact,
    _extract_phone_keys,
)

User = get_user_model()


# ── Standard Pagination ──────────────────────────────────────────────────

class StandardResultsSetPagination(PageNumberPagination):
    page_size = 50
    page_size_query_param = "page_size"
    max_page_size = 200


# ── Consent & Sync Views ─────────────────────────────────────────────────

class ConsentView(APIView):
    """
    POST /api/consent/
    Mark the authenticated employee as having accepted the monitoring disclosure.
    """

    permission_classes = [IsAuthenticated]

    def post(self, request):
        user = request.user
        profile, _ = CallTrackingProfile.objects.get_or_create(user=user)
        profile.consent_given = True
        profile.save(update_fields=["consent_given"])
        return Response(
            {
                "message": "Consent recorded successfully.",
                "consent_given": True,
            },
            status=status.HTTP_200_OK,
        )



# ── Call Log Sync (Employee) ─────────────────────────────────────────────

class CallLogSyncView(APIView):
    """
    POST /api/call-logs/sync/
    Receives a batch of call logs from an employee device.
    Uses bulk_create with ignore_conflicts=True for deduplication.
    """

    permission_classes = [IsAuthenticated]
    default_source = "sim"

    def post(self, request, default_source=None):
        serializer = CallLogSyncSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        fallback_source = default_source or self.default_source
        raw_entries = request.data.get("call_logs")
        call_logs_data = serializer.validated_data["call_logs"]
        user = request.user

        # Build CallLog instances
        instances = []
        for idx, entry in enumerate(call_logs_data):
            raw_source = (
                raw_entries[idx].get("source")
                if isinstance(raw_entries, list) and idx < len(raw_entries) and isinstance(raw_entries[idx], dict)
                else None
            )
            instances.append(
                CallLog(
                    user=user,
                    phone_number=entry["phone_number"],
                    normalized_phone=normalize_phone(entry["phone_number"]),
                    call_type=entry["call_type"],
                    duration=entry["duration"],
                    timestamp=entry["timestamp"],
                    source=raw_source or fallback_source,
                    contact_label=(entry.get("contact_label") or "").strip(),
                )
            )

        # Bulk insert with conflict ignore based on unique (user, phone_number, timestamp)
        created = CallLog.objects.bulk_create(instances, ignore_conflicts=True)
        synced_count = len(created)
        skipped_count = len(instances) - synced_count

        return Response(
            {
                "message": "Sync completed successfully.",
                "synced": synced_count,
                "skipped_duplicates": skipped_count,
                "total_received": len(instances),
            },
            status=status.HTTP_200_OK,
        )


class CallLogNoteView(APIView):
    """
    PATCH / POST /api/call-logs/<int:pk>/note/
    Saves or updates a post-call note for a call log visible to the authenticated user.
    """

    permission_classes = [CanAccessCallTracking]

    def _update_note(self, request, pk):
        call_log = get_object_or_404(CallLog, pk=pk)
        visible_users = _get_visible_call_users(request.user)
        if call_log.user_id != request.user.id and not visible_users.filter(id=call_log.user_id).exists():
            raise PermissionDenied("You do not have permission to update this call note.")

        raw_note = request.data.get("note", "")
        call_log.note = ("" if raw_note is None else str(raw_note)).strip()[:1000]
        call_log.save(update_fields=["note"])
        return Response(
            {
                "id": call_log.id,
                "note": call_log.note,
            },
            status=status.HTTP_200_OK,
        )

    def patch(self, request, pk):
        return self._update_note(request, pk)

    def post(self, request, pk):
        return self._update_note(request, pk)


class CallRecordingUploadView(APIView):
    """
    POST /api/call-logs/upload-recording/
    Accepts multipart audio file from employee device and attaches it to the matching CallLog.
    """

    permission_classes = [IsAuthenticated]
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request):
        audio_file = request.FILES.get("file")
        if not audio_file:
            return Response(
                {"error": "No audio file provided under 'file'."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        user = request.user
        call_log_id = request.data.get("call_log_id")
        phone_number = (request.data.get("phone_number") or "").strip()
        raw_ts = request.data.get("timestamp")
        call_type = (request.data.get("call_type") or "outgoing").lower()
        if call_type not in ("incoming", "outgoing", "missed", "rejected"):
            call_type = "outgoing"
        try:
            duration = max(0, int(request.data.get("duration") or 0))
        except (TypeError, ValueError):
            duration = 0

        target_dt = None
        if raw_ts:
            target_dt = parse_datetime(str(raw_ts))
            if target_dt is None:
                try:
                    ms = float(raw_ts)
                    if ms > 1e11:
                        ms = ms / 1000.0
                    target_dt = datetime.fromtimestamp(ms, tz=timezone.get_current_timezone())
                except (TypeError, ValueError):
                    target_dt = None
        if target_dt is None:
            target_dt = timezone.now()
        elif timezone.is_naive(target_dt):
            target_dt = timezone.make_aware(target_dt, timezone.get_current_timezone())

        call_log = None
        if call_log_id:
            call_log = CallLog.objects.filter(id=call_log_id, user=user).first()

        if call_log is None:
            window_start = target_dt - timedelta(minutes=5)
            window_end = target_dt + timedelta(minutes=5)
            qs = CallLog.objects.filter(
                user=user,
                timestamp__gte=window_start,
                timestamp__lte=window_end,
            )

            def _pick_best_match(candidates_qs):
                candidates = list(candidates_qs)
                if not candidates:
                    return None
                unattached = [c for c in candidates if not c.audio_file]
                pool = unattached or candidates
                return min(
                    pool,
                    key=lambda c: (
                        abs((c.timestamp - target_dt).total_seconds()),
                        abs((c.duration or 0) - duration) if duration > 0 else 0,
                    ),
                )

            if phone_number:
                norm = normalize_phone(phone_number)
                phone_filter = (
                    Q(normalized_phone=norm) | Q(phone_number=phone_number)
                    if norm
                    else Q(phone_number=phone_number)
                )
                call_log = _pick_best_match(qs.filter(phone_filter))
            if call_log is None:
                call_log = _pick_best_match(qs.filter(duration__gt=0))

        if call_log is None:
            if not phone_number:
                phone_number = "Recorded Call"
            call_log = CallLog.objects.create(
                user=user,
                phone_number=phone_number,
                call_type=call_type,
                duration=duration,
                timestamp=target_dt,
            )

        call_log.audio_file = audio_file
        call_log.recording_filename = audio_file.name or "recording.m4a"
        call_log.save(update_fields=["audio_file", "recording_filename"])

        audio_url = request.build_absolute_uri(call_log.audio_file.url)
        return Response(
            {
                "status": "uploaded",
                "call_log_id": call_log.id,
                "audio_url": audio_url,
                "recording_filename": call_log.recording_filename,
            },
            status=status.HTTP_200_OK,
        )


def _filter_active_call_users(queryset):
    """
    Exclude deactivated Django users and HRMS employees marked inactive/terminated.
    """
    from hrms.models import Employee

    return queryset.filter(is_active=True).filter(
        Q(employee_profile__isnull=True)
        | Q(employee_profile__status=Employee.Status.ACTIVE)
    )


def _get_visible_call_users(user):
    """
    Hierarchy-based user visibility for call tracking:
    - Admins / org-wide call_logs.view -> all active non-staff/non-superuser employees
    - Managers (HRMS downline or SalesPerson downline) -> self + active downline user IDs
    - Individual -> self only
    """
    effective = get_user_effective_permissions(user)
    if (
        is_admin(user)
        or "*" in effective
        or "all" in effective.get("call_logs.view", set())
    ):
        return _filter_active_call_users(
            User.objects.filter(is_staff=False, is_superuser=False)
        )

    visible_ids = {user.id}
    downline_ids = get_downline_user_ids(user) or []
    visible_ids.update(downline_ids)

    sub_sp_ids = get_subordinate_salesperson_ids(user) or []
    if sub_sp_ids:
        from customer_dashboard.models import SalesPerson
        sp_uids = SalesPerson.objects.filter(
            id__in=sub_sp_ids, user_id__isnull=False
        ).values_list("user_id", flat=True)
        visible_ids.update(sp_uids)

    return _filter_active_call_users(
        User.objects.filter(id__in=list(visible_ids))
    )


class CallRecordingStreamView(APIView):
    """
    GET /api/call-logs/<int:pk>/audio/
    Streams the uploaded call recording audio file directly (works even with DEBUG=False).
    """

    permission_classes = [CanAccessCallTracking]

    def get(self, request, pk):
        call_log = get_object_or_404(CallLog, pk=pk)
        visible_users = _get_visible_call_users(request.user)
        if call_log.user_id != request.user.id and not visible_users.filter(id=call_log.user_id).exists():
            raise PermissionDenied("You do not have permission to access this recording.")
        if not call_log.audio_file:
            raise Http404("No recording attached to this call.")
        try:
            f = call_log.audio_file.open("rb")
        except Exception:
            raise Http404("Recording file not found on storage.")
        name = (call_log.recording_filename or getattr(call_log.audio_file, "name", "") or "recording.m4a").lower()
        ext_map = {
            ".mp3": "audio/mpeg",
            ".amr": "audio/amr",
            ".awb": "audio/amr-wb",
            ".3gp": "audio/3gpp",
            ".aac": "audio/aac",
            ".ogg": "audio/ogg",
            ".opus": "audio/ogg",
            ".wav": "audio/wav",
            ".flac": "audio/flac",
            ".m4a": "audio/mp4",
            ".mp4": "audio/mp4",
        }
        content_type = "audio/mp4"
        for ext, mime in ext_map.items():
            if name.endswith(ext):
                content_type = mime
                break

        try:
            file_size = call_log.audio_file.size
        except Exception:
            file_size = os.fstat(f.fileno()).st_size

        range_header = request.headers.get("Range") or request.META.get("HTTP_RANGE", "")
        range_match = re.match(r"bytes=(\d*)-(\d*)", range_header.strip()) if range_header else None

        if range_match and file_size:
            start_str, end_str = range_match.groups()
            start = int(start_str) if start_str else 0
            end = int(end_str) if end_str else file_size - 1
            if not start_str and end_str:
                # Suffix byte range: bytes=-500
                suffix_len = int(end_str)
                start = max(0, file_size - suffix_len)
                end = file_size - 1
            end = min(end, file_size - 1)

            if start >= file_size or start > end:
                f.close()
                resp = HttpResponse(status=416)
                resp["Content-Range"] = f"bytes */{file_size}"
                return resp

            length = end - start + 1

            def file_iterator(file_obj, offset, remaining, chunk_size=65536):
                try:
                    file_obj.seek(offset)
                    while remaining > 0:
                        chunk = file_obj.read(min(chunk_size, remaining))
                        if not chunk:
                            break
                        remaining -= len(chunk)
                        yield chunk
                finally:
                    file_obj.close()

            resp = StreamingHttpResponse(
                file_iterator(f, start, length),
                status=206,
                content_type=content_type,
            )
            resp["Content-Length"] = str(length)
            resp["Content-Range"] = f"bytes {start}-{end}/{file_size}"
            resp["Accept-Ranges"] = "bytes"
            return resp

        resp = FileResponse(f, content_type=content_type)
        if file_size:
            resp["Content-Length"] = str(file_size)
        resp["Accept-Ranges"] = "bytes"
        return resp


# ── Admin Dashboard Views ────────────────────────────────────────────────

class AdminProfileView(APIView):
    """
    GET /api/admin/profile/ -> returns admin profile & stats.
    PATCH /api/admin/profile/ -> updates admin username, email, and password.
    """

    permission_classes = [IsAdminRole]

    def get(self, request):
        admin = request.user
        total_employees = User.objects.filter(is_staff=False, is_superuser=False).count()
        return Response(
            {
                "id": admin.id,
                "username": admin.username,
                "email": admin.email,
                "role": get_role(admin),
                "total_employees": total_employees,
            },
            status=status.HTTP_200_OK,
        )

    def patch(self, request):
        admin = request.user
        serializer = AdminProfileUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        data = serializer.validated_data
        if "username" in data and data["username"]:
            new_username = data["username"].strip()
            if User.objects.filter(username=new_username).exclude(id=admin.id).exists():
                return Response(
                    {"username": "This username is already taken."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            admin.username = new_username

        if "email" in data and data["email"]:
            admin.email = data["email"].strip()

        if "password" in data and data["password"]:
            admin.set_password(data["password"])

        admin.save()

        total_employees = User.objects.filter(is_staff=False, is_superuser=False).count()
        return Response(
            {
                "message": "Admin profile updated successfully.",
                "id": admin.id,
                "username": admin.username,
                "email": admin.email,
                "role": get_role(admin),
                "total_employees": total_employees,
            },
            status=status.HTTP_200_OK,
        )


class AdminUserListView(generics.ListAPIView):
    """
    GET /api/admin/users/
    Lists employees visible to the authenticated user based on RBAC & hierarchy.
    """

    serializer_class = UserSerializer
    permission_classes = [CanAccessCallTracking]
    pagination_class = StandardResultsSetPagination

    def get_queryset(self):
        qs = _get_visible_call_users(self.request.user)
        if self.request.query_params.get("exclude_self") in ("1", "true"):
            qs = qs.exclude(id=self.request.user.id)
        if self.request.query_params.get("linked_only") in ("1", "true"):
            qs = qs.filter(
                Q(call_tracking_profile__consent_given=True) | Q(call_logs__isnull=False)
            ).distinct()
        return (
            qs
            .annotate(
                total_call_logs=Count("call_logs"),
                last_call_timestamp=Max("call_logs__timestamp"),
            )
            .order_by("-date_joined")
        )


def _apply_date_range_filter(queryset, start_date, end_date):
    if start_date:
        try:
            start_dt = timezone.make_aware(datetime.strptime(start_date.strip(), "%Y-%m-%d"))
            queryset = queryset.filter(timestamp__gte=start_dt)
        except ValueError:
            pass

    if end_date:
        try:
            end_dt = timezone.make_aware(datetime.strptime(end_date.strip(), "%Y-%m-%d")) + timedelta(days=1)
            queryset = queryset.filter(timestamp__lt=end_dt)
        except ValueError:
            pass

    return queryset


class AdminCallLogView(generics.ListAPIView):
    """
    GET /api/admin/call-logs/?user_id=&start_date=&end_date=
    Lists synced call logs scoped by RBAC & organizational hierarchy.
    """

    serializer_class = CallLogSerializer
    permission_classes = [CanAccessCallTracking]
    pagination_class = StandardResultsSetPagination

    def get_queryset(self):
        visible_users = _get_visible_call_users(self.request.user)
        if self.request.query_params.get("exclude_self") in ("1", "true"):
            visible_users = visible_users.exclude(id=self.request.user.id)
        queryset = CallLog.objects.filter(
            user__in=visible_users
        ).select_related("user", "customer")

        user_id = self.request.query_params.get("user_id")
        if user_id:
            queryset = queryset.filter(user_id=user_id)

        search = self.request.query_params.get("search") or self.request.query_params.get("q")
        if search:
            search = search.strip()
            from customer_dashboard.models import Customer
            from hrms.models import Asset, Employee

            matched_norms = set()
            for phone in Customer.objects.filter(name__icontains=search).exclude(phone="").values_list("phone", flat=True):
                exact_keys, _ = _extract_phone_keys(phone)
                matched_norms.update(exact_keys)
            for phone in Employee.objects.filter(
                Q(first_name__icontains=search) | Q(last_name__icontains=search)
            ).exclude(phone="").values_list("phone", flat=True):
                exact_keys, _ = _extract_phone_keys(phone)
                matched_norms.update(exact_keys)
            for phone in Asset.objects.filter(
                Q(employee__first_name__icontains=search) | Q(employee__last_name__icontains=search)
            ).exclude(phone_number__isnull=True).exclude(phone_number="").values_list("phone_number", flat=True):
                exact_keys, _ = _extract_phone_keys(phone)
                matched_norms.update(exact_keys)

            search_q = (
                Q(phone_number__icontains=search)
                | Q(normalized_phone__icontains=search)
                | Q(contact_label__icontains=search)
                | Q(note__icontains=search)
                | Q(user__username__icontains=search)
                | Q(user__first_name__icontains=search)
                | Q(user__last_name__icontains=search)
                | Q(customer__name__icontains=search)
            )
            if matched_norms:
                search_q |= Q(normalized_phone__in=matched_norms)
            queryset = queryset.filter(search_q)

        source_param = self.request.query_params.get("source")
        if source_param in ("sim", "whatsapp_business"):
            queryset = queryset.filter(source=source_param)

        call_type = self.request.query_params.get("call_type")
        if call_type in ["incoming", "outgoing", "missed", "rejected"]:
            queryset = queryset.filter(call_type=call_type)

        queryset = _apply_date_range_filter(
            queryset,
            self.request.query_params.get("start_date"),
            self.request.query_params.get("end_date"),
        )

        return queryset.order_by("-timestamp")


class AdminStatsView(APIView):
    """
    GET /api/admin/stats/ or GET /api/admin/stats/<user_id>/
    Returns real-time aggregated stats and daily trend directly from CallLog,
    scoped by RBAC & organizational hierarchy.
    """

    permission_classes = [CanAccessCallTracking]

    def get(self, request, user_id=None):
        from django.db.models.functions import TruncDate

        visible_users = _get_visible_call_users(request.user)
        if request.query_params.get("exclude_self") in ("1", "true"):
            visible_users = visible_users.exclude(id=request.user.id)
        user_param = user_id or request.query_params.get("user_id")

        if user_param and str(user_param) not in ["0", "all"]:
            target_user = get_object_or_404(User, id=user_param)
            if not visible_users.filter(id=target_user.id).exists():
                raise PermissionDenied("You do not have permission to view stats for this user.")
            logs = CallLog.objects.filter(user=target_user)
            username = target_user.username
            uid = target_user.id
        else:
            # Visible team aggregated stats
            logs = CallLog.objects.filter(user__in=visible_users)
            username = "Entire Team"
            uid = 0

        source_param = request.query_params.get("source")
        if source_param in ("sim", "whatsapp_business"):
            logs = logs.filter(source=source_param)

        logs = _apply_date_range_filter(
            logs,
            request.query_params.get("start_date"),
            request.query_params.get("end_date"),
        )

        total_calls = logs.count()
        total_duration = logs.aggregate(total=Sum("duration"))["total"] or 0

        # Type breakdown (all-time)
        calls_by_type = {
            "incoming": logs.filter(call_type="incoming").count(),
            "outgoing": logs.filter(call_type="outgoing").count(),
            "missed": logs.filter(call_type="missed").count(),
            "rejected": logs.filter(call_type="rejected").count(),
        }

        # Current-day (24h window: 12:00 AM to 11:59:59 PM local time) breakdown
        local_now = timezone.localtime(timezone.now())
        today_start = local_now.replace(hour=0, minute=0, second=0, microsecond=0)
        today_end = today_start + timedelta(days=1)
        today_logs = logs.filter(timestamp__gte=today_start, timestamp__lt=today_end)
        today_counts = {
            row["call_type"]: row["cnt"]
            for row in today_logs.values("call_type").annotate(cnt=Count("id"))
        }
        today_calls_by_type = {
            "incoming": today_counts.get("incoming", 0),
            "outgoing": today_counts.get("outgoing", 0),
            "missed": today_counts.get("missed", 0),
            "rejected": today_counts.get("rejected", 0),
        }
        today_total_calls = (
            today_calls_by_type["incoming"]
            + today_calls_by_type["outgoing"]
            + today_calls_by_type["missed"]
            + today_calls_by_type["rejected"]
        )
        today_total_duration = today_logs.aggregate(total=Sum("duration"))["total"] or 0

        # Top 5 contacted numbers (computed in SQL instead of loading all rows into Python)
        contact_lookup = build_contact_lookup()
        top_numbers = []
        for row in (
            logs.values("phone_number")
            .annotate(count=Count("id"))
            .order_by("-count")[:5]
        ):
            ctype, cname = resolve_contact(row["phone_number"], lookup=contact_lookup)
            top_numbers.append(
                {
                    "phone_number": row["phone_number"],
                    "count": row["count"],
                    "contact_name": cname,
                    "contact_type": ctype,
                }
            )

        # Real-time daily trend directly from CallLog table
        daily_query = (
            logs.annotate(date=TruncDate("timestamp"))
            .values("date")
            .annotate(
                calls=Count("id"),
                duration=Sum("duration"),
            )
            .order_by("date")
        )
        daily_trend = [
            {
                "date": str(item["date"]),
                "calls": item["calls"],
                "duration": item["duration"] or 0,
            }
            for item in daily_query
        ]

        return Response(
            {
                "source": source_param or "all",
                "user_id": uid,
                "username": username,
                "total_calls": total_calls,
                "total_duration": total_duration,
                "calls_by_type": calls_by_type,
                "today_total_calls": today_total_calls,
                "today_total_duration": today_total_duration,
                "today_calls_by_type": today_calls_by_type,
                "top_numbers": top_numbers,
                "daily_trend": daily_trend,
            },
            status=status.HTTP_200_OK,
        )


@login_required
def call_tracking_dashboard_view(request):
    """Web dashboard for Call Tracking & Analytics (uses session-authenticated REST APIs)."""
    if not CanAccessCallTracking().has_permission(request, None):
        raise PermissionDenied("You do not have permission to access Call Tracking.")
    effective = get_user_effective_permissions(request.user)
    is_adm = bool(is_admin(request.user) or "*" in effective)
    has_team = bool(
        is_adm
        or "all" in effective.get("call_logs.view", set())
        or get_downline_user_ids(request.user)
        or get_subordinate_salesperson_ids(request.user)
    )
    return render(
        request,
        "call_tracking/dashboard.html",
        {
            "has_team": has_team,
            "is_admin_user": is_adm,
            "current_user_id": request.user.id,
            "current_username": request.user.username,
        },
    )


