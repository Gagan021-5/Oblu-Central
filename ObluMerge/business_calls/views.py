from datetime import datetime, timedelta
from django.contrib.auth import get_user_model
from django.contrib.auth.decorators import login_required
from django.core.exceptions import PermissionDenied
from django.db.models import Count, Sum, Max, Q
from django.db.models.functions import TruncDate
from django.shortcuts import get_object_or_404, render
from django.utils import timezone
from rest_framework import generics, status
from rest_framework.pagination import PageNumberPagination
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from access_control.roles import is_admin
from call_tracking.permissions import IsAdminRole
from call_tracking.serializers import _extract_phone_keys
from hrms.models import Employee
from .models import BusinessCallLog
from .serializers import (
    BusinessCallLogSerializer,
    BusinessCallSyncSerializer,
    build_business_contact_lookup,
    resolve_business_contact,
)

User = get_user_model()


class BusinessCallPagination(PageNumberPagination):
    page_size = 50
    page_size_query_param = "page_size"
    max_page_size = 200


def _apply_date_range(qs, start_date_str, end_date_str):
    tz = timezone.get_current_timezone()
    if start_date_str:
        try:
            start_dt = timezone.make_aware(datetime.strptime(start_date_str.strip(), "%Y-%m-%d"), tz)
            qs = qs.filter(timestamp__gte=start_dt)
        except ValueError:
            pass
    if end_date_str:
        try:
            end_dt = timezone.make_aware(datetime.strptime(end_date_str.strip(), "%Y-%m-%d"), tz) + timedelta(days=1)
            qs = qs.filter(timestamp__lt=end_dt)
        except ValueError:
            pass
    return qs


class BusinessCallSyncView(APIView):
    """
    POST /api/business-calls/sync/
    Allows any authenticated employee to upload WhatsApp Business call logs
    from their device (isolated from SIM CallLog; viewing stays admin-only).
    """

    permission_classes = [IsAuthenticated]

    def post(self, request):
        serializer = BusinessCallSyncSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        entries = serializer.validated_data["call_logs"]
        user = request.user

        instances = [
            BusinessCallLog(
                user=user,
                phone_number=entry["phone_number"],
                contact_label=(entry.get("contact_label") or "").strip(),
                call_type=entry["call_type"],
                duration=entry["duration"],
                timestamp=entry["timestamp"],
            )
            for entry in entries
        ]

        created = BusinessCallLog.objects.bulk_create(instances, ignore_conflicts=True)
        return Response(
            {
                "message": "Business call sync completed.",
                "synced": len(created),
                "skipped_duplicates": len(instances) - len(created),
                "total_received": len(instances),
            },
            status=status.HTTP_200_OK,
        )


@login_required
def business_calls_dashboard_view(request):
    """Admin-only web dashboard for isolated WhatsApp Business call logs."""
    if not is_admin(request.user):
        raise PermissionDenied("Only administrators may access Business Calls.")
    return render(
        request,
        "business_calls/dashboard.html",
        {
            "current_user_id": request.user.id,
            "current_username": request.user.username,
        },
    )


class BusinessCallUserListView(APIView):
    """
    GET /api/business-calls/users/
    Admin-only list of active employees whose mobile devices are linked.
    """

    permission_classes = [IsAdminRole]

    def get(self, request):
        qs = (
            User.objects.filter(
                is_active=True,
                is_staff=False,
                is_superuser=False,
            )
            .filter(
                Q(employee_profile__isnull=True)
                | Q(employee_profile__status=Employee.Status.ACTIVE)
            )
            .filter(
                Q(call_tracking_profile__consent_given=True)
                | Q(call_logs__isnull=False)
                | Q(business_call_logs__isnull=False)
            )
            .distinct()
            .annotate(
                total_business_calls=Count("business_call_logs", distinct=True),
                last_call_timestamp=Max("business_call_logs__timestamp"),
            )
            .order_by("-total_business_calls", "username")
        )
        if request.query_params.get("exclude_self") in ("1", "true"):
            qs = qs.exclude(id=request.user.id)

        results = [
            {
                "id": u.id,
                "username": u.username,
                "total_business_calls": u.total_business_calls,
                "last_call_timestamp": u.last_call_timestamp,
                "device_linked": True,
            }
            for u in qs[:200]
        ]
        return Response({"results": results}, status=status.HTTP_200_OK)


class BusinessCallListView(generics.ListAPIView):
    """
    GET /api/business-calls/
    Admin-only paginated list of WhatsApp Business call logs.
    """

    serializer_class = BusinessCallLogSerializer
    permission_classes = [IsAdminRole]
    pagination_class = BusinessCallPagination

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        ctx["contact_lookup"] = build_business_contact_lookup()
        return ctx

    def get_queryset(self):
        queryset = BusinessCallLog.objects.select_related("user", "customer").all()

        if self.request.query_params.get("exclude_self") in ("1", "true"):
            queryset = queryset.exclude(user=self.request.user)

        user_id = self.request.query_params.get("user_id")
        if user_id and str(user_id) not in ("0", "all"):
            queryset = queryset.filter(user_id=user_id)

        call_type = self.request.query_params.get("call_type")
        if call_type in ("incoming", "outgoing", "missed"):
            queryset = queryset.filter(call_type=call_type)

        search = (self.request.query_params.get("search") or "").strip()
        if search:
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
                | Q(user__username__icontains=search)
                | Q(customer__name__icontains=search)
            )
            if matched_norms:
                search_q |= Q(normalized_phone__in=matched_norms)
            queryset = queryset.filter(search_q)

        queryset = _apply_date_range(
            queryset,
            self.request.query_params.get("start_date"),
            self.request.query_params.get("end_date"),
        )
        return queryset.order_by("-timestamp")


class BusinessCallStatsView(APIView):
    """
    GET /api/business-calls/stats/ or /api/business-calls/stats/<user_id>/
    Admin-only WhatsApp Business call stats & daily volume.
    """

    permission_classes = [IsAdminRole]

    def get(self, request, user_id=None):
        user_param = user_id or request.query_params.get("user_id")
        if user_param and str(user_param) not in ("0", "all"):
            target_user = get_object_or_404(User, id=user_param)
            logs = BusinessCallLog.objects.filter(user=target_user)
            uid = target_user.id
            username = target_user.username
        else:
            logs = BusinessCallLog.objects.all()
            if request.query_params.get("exclude_self") in ("1", "true"):
                logs = logs.exclude(user=request.user)
            uid = 0
            username = "All Users"

        logs = _apply_date_range(
            logs,
            request.query_params.get("start_date"),
            request.query_params.get("end_date"),
        )

        total_calls = logs.count()
        total_duration = logs.aggregate(total=Sum("duration"))["total"] or 0
        calls_by_type = {
            "incoming": logs.filter(call_type="incoming").count(),
            "outgoing": logs.filter(call_type="outgoing").count(),
            "missed": logs.filter(call_type="missed").count(),
        }

        contact_lookup = build_business_contact_lookup()
        top_numbers = []
        for row in (
            logs.values("phone_number", "contact_label")
            .annotate(count=Count("id"))
            .order_by("-count")[:5]
        ):
            ctype, cname = resolve_business_contact(
                row["phone_number"],
                lookup=contact_lookup,
                contact_label=row.get("contact_label") or "",
            )
            top_numbers.append(
                {
                    "phone_number": row["phone_number"],
                    "contact_label": row.get("contact_label") or "",
                    "count": row["count"],
                    "contact_name": cname,
                    "contact_type": ctype,
                }
            )

        daily_trend = [
            {
                "date": str(item["date"]),
                "calls": item["calls"],
                "duration": item["duration"] or 0,
            }
            for item in (
                logs.annotate(date=TruncDate("timestamp"))
                .values("date")
                .annotate(calls=Count("id"), duration=Sum("duration"))
                .order_by("date")
            )
        ]

        return Response(
            {
                "user_id": uid,
                "username": username,
                "total_calls": total_calls,
                "total_duration": total_duration,
                "calls_by_type": calls_by_type,
                "top_numbers": top_numbers,
                "daily_trend": daily_trend,
            },
            status=status.HTTP_200_OK,
        )


@login_required
def business_calls_dashboard_view(request):
    """Admin-only web dashboard for isolated WhatsApp Business call logs."""
    if not is_admin(request.user):
        raise PermissionDenied("Only administrators may access Business Calls.")
    return render(
        request,
        "business_calls/dashboard.html",
        {
            "current_user_id": request.user.id,
            "current_username": request.user.username,
        },
    )
