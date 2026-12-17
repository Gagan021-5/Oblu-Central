"""
Customer Dashboard — REST API views for the employee mobile app.
Provides real-time access to Customers, Remarks, Follow-ups, and Tally Voucher status.
"""

import io
import re
from xml.sax.saxutils import escape
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
from django.http import HttpResponse, HttpResponseForbidden
from django.utils import timezone
from django.db import transaction
from django.db.models import Count, DateField, DateTimeField, Exists, IntegerField, OuterRef, Prefetch, Q, Subquery, Sum, Value
from django.db.models.functions import Coalesce, Lower, TruncDate
from rest_framework import generics, status
from rest_framework.exceptions import PermissionDenied
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework.pagination import PageNumberPagination
from rest_framework.authentication import SessionAuthentication
from rest_framework_simplejwt.authentication import JWTAuthentication
from django.shortcuts import get_object_or_404

from access_control.roles import (
    is_admin,
    is_finance,
)
from access_control.services import can, scope_queryset
from .models import (
    SalesPerson,
    Customer,
    CustomerCreditProfile,
    CustomerUnit,
    CustomerRemark,
    CustomerFollowUp,
    CustomerVoucherStatus,
    CrossSellingRemark,
    PaymentDiscussionThread,
    PaymentRemark,
    PaymentExpectedDateHistory,
    PaymentTicketEvent,
)
from .api_serializers import (
    CustomerListSerializer,
    CustomerDetailSerializer,
    CustomerRemarkSerializer,
    CustomerFollowUpSerializer,
    CustomerPaymentSerializer,
)
from .forms import CustomerCreditForm, CustomerReassignForm


EXCLUDED_SALESPERSON_NAMES = [
    "Abhijay",
    "Aditya",
    "Aryan",
    "Charan",
    "Danish",
    "Jackson",
    "Mukesh",
    "Myke",
    "Nimit",
    "Online",
    "Online Order",
    "Raman",
    "test1",
    "Vibhuti",
    "Admin",
    "None",
    "Unknown",
    "Unassigned",
]
EXCLUDED_SALESPERSON_NAMES_SET = {name.strip().lower() for name in EXCLUDED_SALESPERSON_NAMES}



def get_visible_customer_queryset(user):
    """Return customer rows inside the active customer.view RBAC scope."""
    return _customer_scope(user, "customer.view", "customer.view_all", "payment.view")


def _has_customer_permission(user, *permission_keys):
    return bool(
        user.is_superuser or user.is_staff or is_admin(user) or is_finance(user)
        or any(can(user, key) for key in permission_keys)
    )


def _customer_scope(user, *permission_keys):
    """Union the records visible through the user's active database RBAC grants."""
    from functools import reduce
    from operator import or_

    # Admin / finance / staff users always see all customers -- check this FIRST
    # so we never fall through to the empty-queryset branch for privileged users.
    if user.is_superuser or user.is_staff or is_admin(user) or is_finance(user):
        return Customer.objects.all()
    querysets = [scope_queryset(user, key, Customer.objects.all()) for key in permission_keys if can(user, key)]
    if not querysets:
        return Customer.objects.none()
    return reduce(or_, querysets)


def _payment_scope(user, *permission_keys):
    from functools import reduce
    from operator import or_

    base = CustomerVoucherStatus.objects.all()
    querysets = [scope_queryset(user, key, base) for key in permission_keys if can(user, key)]
    if user.is_superuser or user.is_staff or is_admin(user) or is_finance(user):
        return base
    if not querysets:
        return base.none()
    return reduce(or_, querysets)


def _get_customer_for_user(user, customer_id, *permission_keys):
    if not _has_customer_permission(user, *permission_keys):
        raise PermissionDenied("You do not have permission to view customer records.")
    return get_object_or_404(
        _customer_scope(user, *permission_keys).select_related("salesperson", "credit_profile"),
        pk=customer_id,
    )


def _annotate_portfolio_metrics(queryset):
    """Attach the voucher metrics using the fast indexed CustomerVoucherStatus table."""
    from django.db.models import DecimalField, IntegerField
    from decimal import Decimal

    tax_invoices = CustomerVoucherStatus.objects.filter(
        customer_id=OuterRef("pk"),
        voucher_type__iexact="TAX INVOICE",
    )
    order_count = tax_invoices.order_by().values("customer_id").annotate(
        total=Count("id")
    ).values("total")[:1]
    order_value = tax_invoices.order_by().values("customer_id").annotate(
        total=Sum("voucher_amount")
    ).values("total")[:1]
    last_order = tax_invoices.order_by("-voucher_date").values("voucher_date")[:1]
    return queryset.annotate(
        portfolio_total_orders=Coalesce(Subquery(order_count, output_field=IntegerField()), Value(0)),
        portfolio_total_order_value=Coalesce(Subquery(order_value, output_field=DecimalField(max_digits=14, decimal_places=2)), Value(Decimal("0.00"))),
        portfolio_last_order_date=Subquery(last_order, output_field=DateField()),
    )


def _annotate_customer_list_activity(queryset):
    """Compute list-card activity fields in SQL instead of querying per row."""
    today = timezone.now().date()
    cutoff = today - timezone.timedelta(days=90)
    due_followups = CustomerFollowUp.objects.filter(
        customer_id=OuterRef("pk"), followup_date__lte=today, is_completed=False
    ).values("customer_id").annotate(total=Count("id")).values("total")[:1]
    next_followup = CustomerFollowUp.objects.filter(
        customer_id=OuterRef("pk"), followup_date__gte=today, is_completed=False
    ).order_by("followup_date").values("followup_date")[:1]
    last_remark = CustomerRemark.objects.filter(
        customer_id=OuterRef("pk")
    ).order_by("-created_at").values("created_at")[:1]
    remark_count_subquery = CustomerRemark.objects.filter(
        customer_id=OuterRef("pk")
    ).values("customer_id").annotate(total=Count("id")).values("total")[:1]
    return queryset.annotate(
        api_followups_due=Coalesce(Subquery(due_followups, output_field=IntegerField()), Value(0)),
        api_next_followup_date=Subquery(next_followup, output_field=DateField()),
        api_last_remark_at=Subquery(last_remark, output_field=DateTimeField()),
        api_remarks_count=Coalesce(Subquery(remark_count_subquery, output_field=IntegerField()), Value(0)),
        api_has_overdue=Exists(CustomerVoucherStatus.objects.filter(
            customer_id=OuterRef("pk"), is_credit_period_crossed=True
        )),
        api_has_recent_voucher=Exists(CustomerVoucherStatus.objects.filter(
            customer_id=OuterRef("pk"), voucher_date__gte=cutoff
        )),
        api_has_recent_tax_invoice=Exists(CustomerVoucherStatus.objects.filter(
            customer_id=OuterRef("pk"), voucher_type__iexact="TAX INVOICE", voucher_date__gte=cutoff
        )),
    )


class StandardResultsSetPagination(PageNumberPagination):
    page_size = 50
    page_size_query_param = "page_size"
    max_page_size = 200


class CustomerMapPointsView(APIView):
    """Return only geocoded customers visible under the user's customer viewing scope."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        if not _has_customer_permission(request.user, "customer.view_all", "customer.view"):
            raise PermissionDenied("Detailed customer map access is not enabled for this account.")

        points = _customer_scope(
            request.user,
            "customer.view_all",
            "customer.view",
        ).filter(
            latitude__isnull=False,
            longitude__isnull=False,
        ).order_by("name", "pk").values(
            "id", "name", "state", "district", "latitude", "longitude",
        )
        return Response(list(points))

#Authentication , RBAC , Pagination , Filteration
class CustomerListView(generics.ListAPIView):
    """
    GET /api/customers/?search=&filter=&page=
    Lists customers with live credit profile and voucher status.
    """
    serializer_class = CustomerListSerializer
    permission_classes = [IsAuthenticated]
    pagination_class = StandardResultsSetPagination

    def get_queryset(self):
        user = self.request.user
        if not _has_customer_permission(user, "customer.view", "customer.view_all", "payment.view"):
            raise PermissionDenied("Customer Directory access is not enabled for this account.")
        qs = _annotate_customer_list_activity(
            _annotate_portfolio_metrics(
                _customer_scope(user, "customer.view", "customer.view_all", "payment.view")
            )
        ).select_related("salesperson", "unit_membership__unit", "credit_profile")

        # Search
        search = self.request.query_params.get("search", "").strip()
        if search:
            qs = qs.filter(
                Q(name__icontains=search)
                | Q(phone__icontains=search)
                | Q(state__icontains=search)
                | Q(district__icontains=search)
            )

        # Salesperson filter
        salesperson = self.request.query_params.get("salesperson", "").strip()
        if salesperson and salesperson.lower() != "all":
            if salesperson.isdigit():
                qs = qs.filter(salesperson_id=int(salesperson))
            else:
                qs = qs.filter(salesperson__name__iexact=salesperson)

        # State filter
        state = self.request.query_params.get("state", "").strip()
        if state and state.lower() != "all":
            qs = qs.filter(state__iexact=state)

        # Filter tab
        active_filter = self.request.query_params.get("filter", "all").strip().lower()
        today = timezone.now().date()
        if active_filter == "followup_due":
            qs = qs.filter(
                followups__followup_date__lte=today,
                followups__is_completed=False,
            ).distinct()
        elif active_filter == "payment_pending":
            qs = qs.filter(
                Q(credit_profile__outstanding_balance__gt=0)
                | Q(voucher_statuses__is_credit_period_crossed=True)
            ).distinct()
        elif active_filter == "recently_contacted":
            qs = qs.filter(remarks__isnull=False).distinct()

        payment_status = self.request.query_params.get("payment_status", "all").strip().lower()
        has_overdue = Q(voucher_statuses__is_credit_period_crossed=True)
        has_balance = Q(credit_profile__outstanding_balance__gt=0)
        if payment_status == "overdue":
            qs = qs.filter(has_overdue).distinct()
        elif payment_status == "pending":
            qs = qs.filter(has_balance).exclude(has_overdue).distinct()
        elif payment_status == "paid":
            qs = qs.exclude(has_overdue).filter(Q(credit_profile__outstanding_balance__lte=0) | Q(credit_profile__isnull=True)).distinct()
        elif payment_status == "no_payment":
            qs = qs.filter(voucher_statuses__isnull=True).distinct()

        if self.request.query_params.get("has_outstanding", "").lower() == "true":
            qs = qs.filter(has_balance)

        ordering = {
            "name_asc": "name",
            "name_desc": "-name",
            "outstanding_high": "-credit_profile__outstanding_balance",
            "outstanding_low": "credit_profile__outstanding_balance",
        }.get(self.request.query_params.get("ordering", "default"), "name")
        return qs.order_by(ordering, "pk")


class CustomerDetailView(generics.RetrieveAPIView):
    """
    GET /api/customers/{id}/
    Returns full customer detail with remarks, followups, and Tally vouchers.
    """
    serializer_class = CustomerDetailSerializer
    permission_classes = [IsAuthenticated]
    def get_queryset(self):
        user = self.request.user
        keys = tuple(key for key in ("customer.view", "customer.view_all") if can(user, key))
        if not _has_customer_permission(user, *keys):
            return Customer.objects.none()
        return _customer_scope(user, *keys).select_related("salesperson", "credit_profile").prefetch_related(
            "voucher_statuses__voucher", "remarks__salesperson", "followups__salesperson",
            "voucher_statuses__payment_thread__expected_date_history",
        )


class CustomerMobileEditView(APIView):
    """JWT API bridge for the existing customer contact and credit forms."""
    permission_classes = [IsAuthenticated]
    authentication_classes = [JWTAuthentication, SessionAuthentication]

    def _get_customer(self, request, pk):
        return _get_customer_for_user(request.user, pk, "customer.view", "customer.view_all")

    def get(self, request, pk):
        customer = self._get_customer(request, pk)
        can_edit_contact = can(request.user, "customer.edit", customer)
        can_edit_credit = can(request.user, "customer.edit_credit", customer)
        if not can_edit_contact and not can_edit_credit:
            raise PermissionDenied("Customer edit access is not enabled for this account.")

        profile = getattr(customer, "credit_profile", None)
        return Response({
            "customer": {
                "id": customer.pk,
                "phone": customer.phone or "",
                "email": customer.email or "",
                "salesperson_id": customer.salesperson_id,
                "assignedSalesperson": customer.salesperson.name if customer.salesperson else "Unassigned",
                "credit_period_days": profile.credit_period_days if profile else 7,
            },
            "salespersons": list(SalesPerson.objects.order_by("name").values("id", "name")) if can_edit_contact else [],
            "can_edit_contact": can_edit_contact,
            "can_edit_credit": can_edit_credit,
        })

    def patch(self, request, pk):
        customer = self._get_customer(request, pk)
        contact_fields = {"phone", "email", "salesperson"}
        edits_contact = any(field in request.data for field in contact_fields)
        edits_credit = "credit_period_days" in request.data
        if not edits_contact and not edits_credit:
            return Response({"error": "No customer fields were provided."}, status=status.HTTP_400_BAD_REQUEST)
        if edits_contact and not can(request.user, "customer.edit", customer):
            raise PermissionDenied("Contact editing is not enabled for this account.")
        if edits_credit and not can(request.user, "customer.edit_credit", customer):
            raise PermissionDenied("Credit period editing is not enabled for this account.")

        with transaction.atomic():
            # Use of=('self',) to avoid PostgreSQL error with outer joins on nullable fields
            customer = Customer.objects.select_for_update(of=('self',)).select_related("salesperson", "credit_profile").get(pk=customer.pk)
            contact_form = None
            if edits_contact:
                contact_data = {
                    "phone": request.data.get("phone", customer.phone or ""),
                    "email": request.data.get("email", customer.email or ""),
                    "salesperson": request.data.get("salesperson", customer.salesperson_id or ""),
                }
                contact_form = CustomerReassignForm(contact_data, instance=customer)

            credit_form = None
            profile = None
            if edits_credit:
                profile, _ = CustomerCreditProfile.objects.get_or_create(customer=customer)
                credit_form = CustomerCreditForm(
                    {"credit_period_days": request.data.get("credit_period_days")},
                    instance=profile,
                )

            errors = {}
            if contact_form is not None and not contact_form.is_valid():
                errors["contact"] = contact_form.errors
            if credit_form is not None and not credit_form.is_valid():
                errors["credit"] = credit_form.errors
            if errors:
                return Response({"errors": errors}, status=status.HTTP_400_BAD_REQUEST)

            if contact_form is not None:
                customer = contact_form.save()
            if credit_form is not None:
                profile = credit_form.save()
                # Synchronize overdue status across unpaid vouchers
                today = timezone.localdate()
                new_days = profile.credit_period_days or 7
                for vs in customer.voucher_statuses.filter(is_fully_paid=False).select_related("voucher"):
                    if vs.voucher and vs.voucher.date:
                        elapsed = (today - vs.voucher.date).days
                        vs.credit_days_elapsed = elapsed
                        vs.is_credit_period_crossed = elapsed > new_days
                        vs.save(update_fields=["credit_days_elapsed", "is_credit_period_crossed"])

        customer.refresh_from_db()
        profile = CustomerCreditProfile.objects.filter(customer=customer).first()
        return Response({
            "success": True,
            "customer": CustomerListSerializer(customer, context={"request": request}).data,
            "credit_period_days": profile.credit_period_days if profile else 7,
        })


class CustomerRemarkCreateView(APIView):
    """
    POST /api/customers/{id}/remarks/
    Add a new remark to a customer.
    """
    permission_classes = [IsAuthenticated]

    def post(self, request, pk):
        customer = _get_customer_for_user(request.user, pk, "customer.view", "customer.view_all")
        salesperson = SalesPerson.objects.filter(user=request.user).first() or customer.salesperson
        if not salesperson:
            return Response({"error": "Link a salesperson to your account or assign one to this customer before adding remarks."}, status=400)

        remark_text = request.data.get("remark", "").strip() or request.data.get("text", "").strip()
        if not remark_text:
            return Response(
                {"error": "Remark text is required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        remark = CustomerRemark.objects.create(
            customer=customer,
            salesperson=salesperson,
            remark=remark_text,
        )

        return Response(
            CustomerRemarkSerializer(remark).data,
            status=status.HTTP_201_CREATED,
        )


class CustomerFollowUpListCreateView(APIView):
    """
    GET  /api/customers/{id}/followups/
    POST /api/customers/{id}/followups/
    """
    permission_classes = [IsAuthenticated]

    def get(self, request, pk):
        customer = _get_customer_for_user(request.user, pk, "customer.view", "customer.view_all")
        followups = CustomerFollowUp.objects.filter(customer=customer).order_by("-followup_date")
        return Response(CustomerFollowUpSerializer(followups, many=True).data)

    def post(self, request, pk):
        customer = _get_customer_for_user(request.user, pk, "customer.view", "customer.view_all")
        salesperson = SalesPerson.objects.filter(user=request.user).first() or customer.salesperson
        if not salesperson:
            return Response({"error": "Link a salesperson to your account or assign one to this customer before scheduling follow-ups."}, status=400)

        date_val = request.data.get("followup_date") or request.data.get("date")
        note = request.data.get("note") or request.data.get("notes") or request.data.get("purpose", "")

        if not date_val:
            date_val = timezone.now().date() + timezone.timedelta(days=1)
        elif isinstance(date_val, str):
            try:
                from datetime import datetime
                date_val = datetime.strptime(date_val, "%Y-%m-%d").date()
            except Exception:
                try:
                    from datetime import datetime
                    date_val = datetime.strptime(date_val, "%d %b %Y").date()
                except Exception:
                    date_val = timezone.now().date() + timezone.timedelta(days=1)

        followup = CustomerFollowUp.objects.create(
            customer=customer,
            salesperson=salesperson,
            followup_date=date_val,
            note=note,
        )

        return Response(
            CustomerFollowUpSerializer(followup).data,
            status=status.HTTP_201_CREATED,
        )


class CustomerPaymentTicketActionView(APIView):
    """
    POST /api/customers/{id}/payment-ticket/
    Raise or resolve a payment discussion ticket on a voucher status.
    Payload: {"payment_id": 123, "action": "raise" | "solve"}
    """
    permission_classes = [IsAuthenticated]

    def post(self, request, pk):
        customer = _get_customer_for_user(request.user, pk, "payment.view", "customer.view", "customer.view_all")
        payment_id = request.data.get("payment_id")
        action = request.data.get("action", "raise").lower()

        voucher_status = get_object_or_404(
            _payment_scope(request.user, "payment.view", "customer.view", "customer.view_all"),
            id=payment_id,
            customer=customer,
        )

        thread, _ = PaymentDiscussionThread.objects.get_or_create(
            voucher_status=voucher_status
        )
        email_sent = False

        if action == "raise":
            thread.raise_ticket(request.user)
            PaymentTicketEvent.objects.create(thread=thread, event_type="RAISED", performed_by=request.user)
            from django.conf import settings
            from django.core.mail import EmailMultiAlternatives
            salesperson = customer.salesperson
            salesperson_email = salesperson.user.email if salesperson and salesperson.user else ""
            recipients = [salesperson_email] if salesperson_email else []
            cc = [address for address in ("abhijay.obluhc@gmail.com", request.user.email) if address]
            if recipients or cc:
                invoice = voucher_status.voucher.voucher_number if voucher_status.voucher else f"INV-{voucher_status.pk}"
                message = EmailMultiAlternatives(
                    subject=f"Payment ticket raised for {customer.name}",
                    body=(f"{request.user.username} raised a payment ticket.\n\n"
                          f"Customer: {customer.name}\nInvoice: {invoice}\n"
                          "Please review the payment thread in the CRM."),
                    from_email=getattr(settings, "DEFAULT_FROM_EMAIL", None),
                    to=recipients,
                    cc=cc,
                )
                try:
                    email_sent = message.send(fail_silently=False) == 1
                except Exception:
                    email_sent = False
            else:
                email_sent = False
        elif action == "solve":
            thread.solve_ticket(request.user)
            PaymentTicketEvent.objects.create(thread=thread, event_type="SOLVED", performed_by=request.user)
            email_sent = False
        elif action == "expected":
            expected_date = request.data.get("expected_date")
            if not expected_date:
                return Response({"error": "expected_date is required."}, status=400)
            try:
                from datetime import date as date_type
                expected_date = date_type.fromisoformat(expected_date)
            except (TypeError, ValueError):
                return Response({"error": "expected_date must use YYYY-MM-DD format."}, status=400)
            PaymentExpectedDateHistory.objects.create(thread=thread, expected_date=expected_date, set_by=request.user)
            email_sent = False
        elif action == "remark":
            remark = str(request.data.get("remark") or "").strip()
            if not remark:
                return Response({"error": "remark is required."}, status=400)
            PaymentRemark.objects.create(thread=thread, remark=remark, created_by=request.user)
            email_sent = False
        elif action == "email":
            recipient = (customer.email or "").strip()
            if not recipient:
                return Response({"error": "This customer does not have an email address."}, status=400)
            from django.conf import settings
            from django.core.mail import EmailMultiAlternatives
            invoice = voucher_status.voucher.voucher_number if voucher_status.voucher else f"INV-{voucher_status.pk}"
            email = EmailMultiAlternatives(
                subject=f"Payment reminder for invoice {invoice}",
                body=(f"Dear {customer.name},\n\nThis is a reminder regarding invoice {invoice}. "
                      f"Outstanding amount: ₹{voucher_status.unpaid_amount or 0}.\n\n"
                      "Please contact our accounts team if you have already made this payment."),
                from_email=getattr(settings, "DEFAULT_FROM_EMAIL", None),
                to=[recipient],
                cc=["finance@oblutools.com"],
            )
            try:
                if email.send(fail_silently=False) != 1:
                    return Response({"error": "The reminder email could not be sent."}, status=502)
            except Exception as exc:
                return Response({"error": f"Failed to send reminder email: {exc}"}, status=502)
            email_sent = True
        else:
            return Response({"error": "Unsupported payment action."}, status=400)

        voucher_status.refresh_from_db()

        return Response(
            {
                "success": True,
                "ticket_status": thread.ticket_status,
                "email_sent": email_sent,
                "payment": CustomerPaymentSerializer(voucher_status).data,
            },
            status=status.HTTP_200_OK,
        )


class DashboardStatsView(APIView):
    """
    GET /api/dashboard/stats/
    Returns live CRM overview KPIs for the employee / admin mobile dashboard.
    """
    permission_classes = [IsAuthenticated]

    def get(self, request):
        cust_qs = get_visible_customer_queryset(request.user)

        total_customers = cust_qs.count()

        # Follow-ups due
        today = timezone.now().date()
        active_cutoff = today - timezone.timedelta(days=90)
        active_customers_count = cust_qs.filter(
            voucher_statuses__voucher_type__iexact="TAX INVOICE",
            voucher_statuses__voucher_date__gte=active_cutoff,
        ).distinct().count()
        followups_due = CustomerFollowUp.objects.filter(
            followup_date__lte=today, is_completed=False
        )
        followups_due = followups_due.filter(customer__in=cust_qs)
        followups_due_count = followups_due.count()

        # Overdue payment vouchers
        overdue_qs = CustomerVoucherStatus.objects.filter(is_credit_period_crossed=True)
        overdue_qs = overdue_qs.filter(customer__in=cust_qs)
        overdue_count = overdue_qs.count()
        pending_customers_count = cust_qs.filter(
            credit_profile__outstanding_balance__gt=0
        ).distinct().count()

        # A real seven-day activity series for the same customers the user may
        # see. Remarks are touchpoints; scheduled follow-ups are counted by
        # their scheduled date. Empty days stay zero rather than using samples.
        week_start = today - timezone.timedelta(days=6)
        day_dates = [week_start + timezone.timedelta(days=offset) for offset in range(7)]
        remark_counts = {
            row["day"]: row["total"]
            for row in CustomerRemark.objects.filter(
                customer__in=cust_qs,
                created_at__date__range=(week_start, today),
            ).annotate(day=TruncDate("created_at")).values("day").annotate(total=Count("id"))
        }
        followup_counts = {
            row["followup_date"]: row["total"]
            for row in CustomerFollowUp.objects.filter(
                customer__in=cust_qs,
                followup_date__range=(week_start, today),
            ).values("followup_date").annotate(total=Count("id"))
        }
        weekly_activity = [{
            "date": day.isoformat(),
            "day": day.strftime("%a"),
            "interactions": remark_counts.get(day, 0),
            "followups": followup_counts.get(day, 0),
        } for day in day_dates]

        # Total outstanding
        total_balance = cust_qs.aggregate(
            total=Sum("credit_profile__outstanding_balance")
        )["total"] or 0

        # Leads count
        from leads.models import Lead
        leads_count = scope_queryset(request.user, "lead.view", Lead.objects.all()).count() if can(request.user, "lead.view") else 0

        return Response(
            {
                "totalCustomers": total_customers,
                "activeCustomersCount": active_customers_count,
                "followUpsDueCount": followups_due_count,
                "pendingPaymentsCount": pending_customers_count,
                "overduePaymentsCount": overdue_count,
                "weeklyCustomerActivity": weekly_activity,
                "totalOutstandingNum": float(abs(total_balance)),
                "totalOutstandingFormatted": f"₹{int(abs(total_balance)):,}",
                "totalLeadsCount": leads_count,
                "syncHealth": "100% Live",
            }
        )


class CustomerChartsView(APIView):
    """
    GET /api/customers/charts/
    Returns distribution data for charts in the mobile app, matching web dashboard metrics.
    """
    permission_classes = [IsAuthenticated]

    def get(self, request):
        from django.db.models import Count, Q
        if not _has_customer_permission(request.user, "customer.view_all", "customer.view"):
            raise PermissionDenied("Customer analytics access is not enabled for this account.")
        cust_qs = _customer_scope(request.user, "customer.view_all", "customer.view")
        total_customers = cust_qs.count()

        cutoff_date = timezone.now().date() - timezone.timedelta(days=90)
        active_cust_ids = set(
            CustomerVoucherStatus.objects.filter(
                customer__in=cust_qs,
                voucher_type__iexact="TAX INVOICE",
                voucher_date__gte=cutoff_date,
            ).values_list("customer_id", flat=True)
        )
        active_count = len(active_cust_ids)
        inactive_count = max(0, total_customers - active_count)

        # Salespersons count & distribution (exclude EXCLUDED_SALESPERSON_NAMES, order by customer count descending)
        sp_counts = (
            cust_qs.values("salesperson__id", "salesperson__name")
            .annotate(count=Count("id"))
            .order_by("-count")
        )
        salesperson_dist = []
        for s in sp_counts:
            sp_name = s["salesperson__name"] or "Unassigned"
            if not sp_name or sp_name.strip().lower() in EXCLUDED_SALESPERSON_NAMES_SET:
                continue
            sp_id = s["salesperson__id"]
            sp_active = len([cid for cid in active_cust_ids if cust_qs.filter(id=cid, salesperson_id=sp_id).exists()]) if sp_id else 0
            salesperson_dist.append({
                "name": sp_name,
                "customers": s["count"],
                "active": sp_active,
                "inactive": max(0, s["count"] - sp_active),
            })

        # States count & distribution (with active counts)
        state_counts = (
            cust_qs.exclude(state__isnull=True).exclude(state="")
            .values("state")
            .annotate(count=Count("id"))
            .order_by("-count")
        )
        state_dist = []
        for s in state_counts[:20]:
            st_name = s["state"]
            st_active = len([cid for cid in active_cust_ids if cust_qs.filter(id=cid, state__iexact=st_name).exists()])
            state_dist.append({
                "state": st_name,
                "count": s["count"],
                "active": st_active,
                "inactive": max(0, s["count"] - st_active),
            })
        total_states = state_counts.count()
        total_salespersons = len(salesperson_dist)

        voucher_qs = CustomerVoucherStatus.objects.filter(customer__in=cust_qs)
        vouchers_total = voucher_qs.count()
        vouchers_overdue = voucher_qs.filter(is_credit_period_crossed=True).count()
        vouchers_pending = voucher_qs.filter(
            Q(is_unpaid=True) | Q(is_partially_paid=True)
        ).count()
        vouchers_paid = voucher_qs.filter(is_fully_paid=True).count()

        total_balance = cust_qs.aggregate(
            total=Sum("credit_profile__outstanding_balance")
        )["total"] or 0

        return Response({
            "totalCustomers": total_customers,
            "salespersonsCount": total_salespersons,
            "statesCount": total_states,
            "activeCustomers": active_count,
            "inactiveCustomers": inactive_count,
            "salespersonDistribution": salesperson_dist,
            "stateDistribution": state_dist,
            "vouchers": {
                "total": vouchers_total,
                "overdue": vouchers_overdue,
                "pending": vouchers_pending,
                "paid": vouchers_paid,
            },
            "totalOutstanding": float(abs(total_balance)),
            "totalOutstandingFormatted": f"₹{int(abs(total_balance)):,}",
        })


class CustomerStateDistrictsView(APIView):
    """
    GET /api/customers/state-districts/?state=<state_name>
    Returns district-wise customer counts and activity for a given state.
    """
    permission_classes = [IsAuthenticated]

    def get(self, request):
        from django.db.models import Count, Q
        if not _has_customer_permission(request.user, "customer.view_all", "customer.view"):
            raise PermissionDenied("Customer analytics access is not enabled for this account.")

        target_state = request.query_params.get("state", "").strip()
        if not target_state:
            return Response({"error": "state query parameter is required"}, status=400)

        cust_qs = _customer_scope(request.user, "customer.view_all", "customer.view")
        state_custs = cust_qs.filter(state__iexact=target_state)
        total_customers = state_custs.count()

        cutoff_date = timezone.now().date() - timezone.timedelta(days=90)
        active_cust_ids = set(
            CustomerVoucherStatus.objects.filter(
                customer__in=state_custs,
                voucher_type__iexact="TAX INVOICE",
                voucher_date__gte=cutoff_date,
            ).values_list("customer_id", flat=True)
        )
        active_count = len(active_cust_ids)
        inactive_count = max(0, total_customers - active_count)

        district_counts = (
            state_custs.exclude(district__isnull=True).exclude(district="")
            .values("district")
            .annotate(count=Count("id"))
            .order_by("-count")
        )

        district_dist = []
        for d in district_counts:
            dist_name = d["district"].strip()
            # Count active customers for this district
            dist_active = len([
                cid for cid in active_cust_ids
                if state_custs.filter(id=cid, district__iexact=dist_name).exists()
            ])
            district_dist.append({
                "district": dist_name,
                "count": d["count"],
                "active": dist_active,
                "inactive": max(0, d["count"] - dist_active),
            })

        unassigned_count = state_custs.filter(Q(district__isnull=True) | Q(district="")).count()
        if unassigned_count > 0:
            unassigned_active = len([
                cid for cid in active_cust_ids
                if state_custs.filter(id=cid).filter(Q(district__isnull=True) | Q(district="")).exists()
            ])
            district_dist.append({
                "district": "Unassigned / Other",
                "count": unassigned_count,
                "active": unassigned_active,
                "inactive": max(0, unassigned_count - unassigned_active),
            })

        return Response({
            "state": target_state,
            "totalCustomers": total_customers,
            "activeCustomers": active_count,
            "inactiveCustomers": inactive_count,
            "districtCount": len(district_counts),
            "districtDistribution": district_dist,
        })


class CustomerFilterOptionsView(APIView):
    """
    GET /api/customers/filter-options/
    Returns available salespersons and distinct states for filtering.
    """
    permission_classes = [IsAuthenticated]

    def get(self, request):
        if not _has_customer_permission(request.user, "customer.view", "customer.view_all", "payment.view"):
            raise PermissionDenied("Customer access not enabled.")
        base_salespersons = SalesPerson.objects.exclude(name__in=EXCLUDED_SALESPERSON_NAMES).order_by(Lower("name"))
        salespersons = scope_queryset(request.user, "customer.view", base_salespersons)
        active_salespersons = [
            {"id": sp.id, "name": sp.name}
            for sp in salespersons
            if sp.name and sp.name.strip().lower() not in EXCLUDED_SALESPERSON_NAMES_SET
        ]
        states = Customer.objects.exclude(state__isnull=True).exclude(state="").values_list("state", flat=True).distinct().order_by("state")
        invalid_states = {"nan", "tami", "none", "null", "n/a", "na", "-"}
        return Response({
            "salespersons": active_salespersons,
            "states": [
                s.strip()
                for s in states
                if s and s.strip() and s.strip().lower() not in invalid_states
            ],
        })


class CustomerExportPdfView(APIView):
    """
    GET /api/customers/export/?state=&salesperson=&search=&payment_status=&has_outstanding=&ordering=&token=
    Exports filtered customers to a downloadable PDF file. Only accessible to Admins.
    """
    permission_classes = [AllowAny]

    def get(self, request):
        user = request.user
        if not user.is_authenticated:
            token = request.query_params.get("token")
            if token:
                try:
                    from rest_framework_simplejwt.tokens import AccessToken
                    from django.contrib.auth import get_user_model
                    data = AccessToken(token)
                    user = get_user_model().objects.get(id=data["user_id"])
                    request.user = user
                except Exception:
                    pass

        if not user.is_authenticated or not (user.is_superuser or user.is_staff or is_admin(user) or can(user, "customer.view_all")):
            return HttpResponseForbidden("Admin access required to export customer records.")

        qs = (
            Customer.objects.select_related("salesperson", "credit_profile")
            .annotate(
                has_overdue=Exists(
                    CustomerVoucherStatus.objects.filter(
                        customer=OuterRef("pk"),
                        is_credit_period_crossed=True,
                    )
                ),
                has_any_voucher=Exists(
                    CustomerVoucherStatus.objects.filter(
                        customer=OuterRef("pk"),
                    )
                ),
                latest_remark_at=Subquery(
                    CustomerRemark.objects.filter(customer=OuterRef("pk"))
                    .order_by("-created_at")
                    .values("created_at")[:1]
                ),
            )
        )

        filter_labels = []

        # Filters matching CustomerListView
        state = request.query_params.get("state", "").strip()
        if state and state.lower() != "all":
            qs = qs.filter(state__iexact=state)
            filter_labels.append(f"State: {state}")

        salesperson = request.query_params.get("salesperson", "").strip()
        salesperson_label = ""
        if salesperson and salesperson.lower() != "all":
            if salesperson.isdigit():
                sp_obj = SalesPerson.objects.filter(id=int(salesperson)).first()
                salesperson_label = sp_obj.name if sp_obj else salesperson
                qs = qs.filter(salesperson_id=int(salesperson))
            else:
                salesperson_label = salesperson
                qs = qs.filter(salesperson__name__iexact=salesperson)
            filter_labels.append(f"Salesperson: {salesperson_label}")

        search = request.query_params.get("search", "").strip()
        if search:
            qs = qs.filter(
                Q(name__icontains=search)
                | Q(phone__icontains=search)
                | Q(state__icontains=search)
                | Q(district__icontains=search)
                | Q(email__icontains=search)
            )
            filter_labels.append(f"Search: {search}")

        payment_status = request.query_params.get("payment_status", "all").strip().lower()
        has_balance_q = Q(credit_profile__outstanding_balance__gt=0)
        if payment_status == "overdue":
            qs = qs.filter(has_overdue=True)
            filter_labels.append("Status: Overdue")
        elif payment_status == "pending":
            qs = qs.filter(has_balance_q, has_overdue=False)
            filter_labels.append("Status: Pending")
        elif payment_status == "paid":
            qs = qs.filter(has_overdue=False).filter(
                Q(credit_profile__outstanding_balance__lte=0) | Q(credit_profile__isnull=True)
            )
            filter_labels.append("Status: Paid")
        elif payment_status == "no_payment":
            qs = qs.filter(has_any_voucher=False)
            filter_labels.append("Status: No Payment")

        if request.query_params.get("has_outstanding", "").lower() == "true":
            qs = qs.filter(has_balance_q)
            filter_labels.append("Balance: Outstanding Only")

        ordering_key = request.query_params.get("ordering", "default").strip()
        ordering = {
            "name_asc": "name",
            "name_desc": "-name",
            "outstanding_high": "-credit_profile__outstanding_balance",
            "outstanding_low": "credit_profile__outstanding_balance",
        }.get(ordering_key, "name")
        qs = qs.order_by(ordering, "pk")

        customers = list(qs)
        total_customers = len(customers)
        total_outstanding = sum(
            float(c.credit_profile.outstanding_balance)
            if getattr(c, "credit_profile", None) and c.credit_profile.outstanding_balance
            else 0.0
            for c in customers
        )

        output = io.BytesIO()
        doc = SimpleDocTemplate(
            output,
            pagesize=landscape(A4),
            leftMargin=24,
            rightMargin=24,
            topMargin=24,
            bottomMargin=24,
            title="Oblu Customer Directory",
        )

        styles = getSampleStyleSheet()
        title_style = ParagraphStyle(
            "ObluTitle",
            parent=styles["Heading1"],
            fontName="Helvetica-Bold",
            fontSize=15,
            textColor=colors.HexColor("#111827"),
            spaceAfter=4,
        )
        meta_style = ParagraphStyle(
            "ObluMeta",
            parent=styles["Normal"],
            fontName="Helvetica",
            fontSize=8.5,
            textColor=colors.HexColor("#4B5563"),
            spaceAfter=10,
            leading=12,
        )
        header_cell_style = ParagraphStyle(
            "ObluHeaderCell",
            parent=styles["Normal"],
            fontName="Helvetica-Bold",
            fontSize=8,
            textColor=colors.white,
            leading=10,
        )
        cell_style = ParagraphStyle(
            "ObluCell",
            parent=styles["Normal"],
            fontName="Helvetica",
            fontSize=7.8,
            textColor=colors.HexColor("#1F2937"),
            leading=10,
        )
        cell_right_style = ParagraphStyle(
            "ObluCellRight",
            parent=cell_style,
            alignment=2,
        )

        generated_at = timezone.localtime(timezone.now()).strftime("%d %b %Y, %I:%M %p")
        active_filters_text = " | ".join(filter_labels) if filter_labels else "All Customers (No Filters)"

        elements = [
            Paragraph("Oblu Customer Directory", title_style),
            Paragraph(
                f"<b>Generated:</b> {escape(generated_at)} &nbsp;&nbsp;|&nbsp;&nbsp; "
                f"<b>Customers:</b> {total_customers} &nbsp;&nbsp;|&nbsp;&nbsp; "
                f"<b>Total Outstanding:</b> INR {total_outstanding:,.2f}<br/>"
                f"<b>Filters:</b> {escape(active_filters_text)}",
                meta_style,
            ),
        ]

        if not customers:
            elements.append(Spacer(1, 16))
            elements.append(Paragraph("No customers matched the selected filters.", cell_style))
        else:
            headers = [
                "#",
                "Customer Name",
                "Email",
                "Phone",
                "District / State",
                "Address",
                "Salesperson",
                "Status",
                "Outstanding (INR)",
                "Credit",
                "Last Contact",
            ]
            table_data = [[Paragraph(escape(h), header_cell_style) for h in headers]]

            for idx, cust in enumerate(customers, start=1):
                credit_profile = getattr(cust, "credit_profile", None)
                outstanding = float(credit_profile.outstanding_balance) if credit_profile and credit_profile.outstanding_balance else 0.0
                credit_days = credit_profile.credit_period_days if credit_profile else 7
                sp_name = cust.salesperson.name if cust.salesperson else "Unassigned"
                district_part = (cust.district or "").strip()
                state_part = (cust.state or "").strip()
                location = ", ".join(p for p in (district_part, state_part) if p) or "-"
                raw_addr = (cust.address or "").strip()
                clean_pin = re.sub(r"\.0+$", "", str(cust.pincode or "").strip())
                if raw_addr and clean_pin and clean_pin not in raw_addr:
                    full_address = f"{raw_addr} - {clean_pin}"
                else:
                    full_address = raw_addr or "-"

                if getattr(cust, "has_overdue", False):
                    status_label = "Overdue"
                elif outstanding > 0:
                    status_label = "Pending"
                else:
                    status_label = "Paid"

                latest_remark_at = getattr(cust, "latest_remark_at", None)
                if latest_remark_at:
                    last_contact = timezone.localtime(latest_remark_at).strftime("%d %b %Y")
                else:
                    last_contact = "No recent contact"

                table_data.append([
                    Paragraph(str(idx), cell_style),
                    Paragraph(escape(cust.name or "-"), cell_style),
                    Paragraph(escape(cust.email or "-"), cell_style),
                    Paragraph(escape(str(cust.phone or "-")), cell_style),
                    Paragraph(escape(location), cell_style),
                    Paragraph(escape(full_address), cell_style),
                    Paragraph(escape(sp_name), cell_style),
                    Paragraph(escape(status_label), cell_style),
                    Paragraph(f"{outstanding:,.2f}", cell_right_style),
                    Paragraph(f"{credit_days}d", cell_right_style),
                    Paragraph(escape(last_contact), cell_style),
                ])

            col_widths = [24, 114, 72, 68, 78, 144, 68, 48, 66, 36, 74]
            table = Table(table_data, colWidths=col_widths, repeatRows=1)
            table.setStyle(TableStyle([
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#00A879")),
                ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F8FAFC")]),
                ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#E5E7EB")),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                ("LEFTPADDING", (0, 0), (-1, -1), 5),
                ("RIGHTPADDING", (0, 0), (-1, -1), 5),
            ]))
            elements.append(table)

        doc.build(elements)
        output.seek(0)

        slug_parts = ["customers"]
        if state and state.lower() != "all":
            slug_parts.append(re.sub(r"[^A-Za-z0-9]+", "_", state).strip("_"))
        else:
            slug_parts.append("all_states")
        if salesperson_label:
            slug_parts.append(re.sub(r"[^A-Za-z0-9]+", "_", salesperson_label).strip("_"))
        filename = "_".join(p for p in slug_parts if p) + ".pdf"

        response = HttpResponse(output.getvalue(), content_type="application/pdf")
        response["Content-Disposition"] = f'attachment; filename="{filename}"'
        return response


CustomerExportExcelView = CustomerExportPdfView


class PaymentFollowupExportView(APIView):
    """
    GET /api/customers/workspace/payment-followups/export/?type=excel|pdf&salesperson=&q=&status_filter=&token=
    JWT-authenticated wrapper around web export_payment_followup for mobile Excel & PDF downloads.
    """
    permission_classes = [AllowAny]

    def get(self, request):
        user = request.user
        if not user.is_authenticated:
            token = request.query_params.get("token")
            if token:
                try:
                    from rest_framework_simplejwt.tokens import AccessToken
                    from django.contrib.auth import get_user_model
                    data = AccessToken(token)
                    user = get_user_model().objects.get(id=data["user_id"])
                    request.user = user
                    request._request.user = user
                except Exception:
                    pass

        if not user.is_authenticated or not (
            user.is_superuser or user.is_staff or is_admin(user) or can(user, "payment.view")
        ):
            return HttpResponseForbidden("You do not have permission to export payment follow-ups.")

        from .views import export_payment_followup
        return export_payment_followup(request._request)


class CustomerWorkspaceToolsView(APIView):
    """Small mobile endpoints for the customer workspace tools.

    Every customer-facing result is scoped to the authenticated user's existing
    customer visibility. Administrative actions remain limited to staff/admin.
    """
    permission_classes = [IsAuthenticated]

    @staticmethod
    def _role_keys(user):
        keys = set()
        try:
            for assignment in user.employee_profile.role_assignments.filter(is_active=True):
                if assignment.is_currently_valid():
                    keys.add(assignment.role.role_key.lower())
        except Exception:
            pass
        try:
            sp = SalesPerson.objects.filter(user=user).first()
            if sp and getattr(sp, "role", None):
                keys.add(sp.role.strip().lower().replace(" ", "_"))
        except Exception:
            pass
        try:
            if getattr(user, "role", None):
                keys.add(user.role.strip().lower().replace(" ", "_"))
        except Exception:
            pass
        return keys

    @classmethod
    def _has_role(cls, user, *keys):
        return bool(cls._role_keys(user).intersection(keys))

    def get(self, request, tool):
        from datetime import date
        from calendar import monthrange
        from django.db.models import Q

        if tool == "team-customers":
            if not _has_customer_permission(request.user, "customer.view", "customer.view_all"):
                raise PermissionDenied("Team customer access is not enabled for this account.")
            base_scope = _customer_scope(request.user, "customer.view", "customer.view_all")
            raw_sp_names = base_scope.exclude(salesperson__isnull=True).values_list("salesperson__name", flat=True).distinct()
            sp_names = sorted(list(set(
                name for name in raw_sp_names
                if name and name.strip().lower() not in EXCLUDED_SALESPERSON_NAMES_SET
            )))

            target_scope = base_scope
            sp_param = request.query_params.get("salesperson")
            if sp_param and sp_param != "All Salespeople":
                if str(sp_param).isdigit():
                    target_scope = target_scope.filter(salesperson_id=int(sp_param))
                else:
                    target_scope = target_scope.filter(salesperson__name__iexact=str(sp_param).strip())

            q_search = request.query_params.get("search", "").strip()
            if q_search:
                target_scope = target_scope.filter(
                    Q(name__icontains=q_search) |
                    Q(phone__icontains=q_search) |
                    Q(district__icontains=q_search) |
                    Q(state__icontains=q_search) |
                    Q(unit_membership__unit__name__icontains=q_search)
                )

            # Query all matching customers in target_scope with complete metrics
            annotated_qs = _annotate_customer_list_activity(
                _annotate_portfolio_metrics(target_scope)
            ).select_related("salesperson", "unit_membership__unit", "credit_profile").order_by("name")

            raw_customers = list(annotated_qs)
            serialized_members = CustomerListSerializer(raw_customers, many=True, context={"request": request}).data
            member_dict = {row["id"]: row for row in serialized_members}

            # Group into Units and Standalone accounts identical to website's AdminSalesPersonCustomersView
            unit_map = {}
            standalone_rows = []

            for cust in raw_customers:
                cust_data = member_dict.get(cust.id) or CustomerListSerializer(cust, context={"request": request}).data
                membership = getattr(cust, "unit_membership", None)
                if membership:
                    uid = membership.unit_id
                    if uid not in unit_map:
                        unit_map[uid] = {
                            "unit_obj": membership.unit,
                            "members_models": [],
                            "members": [],
                        }
                    unit_map[uid]["members_models"].append(cust)
                    unit_map[uid]["members"].append(cust_data)
                else:
                    cust_data["is_unit"] = False
                    standalone_rows.append(cust_data)

            enriched_units = []
            for uid, data in unit_map.items():
                unit_obj = data["unit_obj"]
                members_models = data["members_models"]
                members = data["members"]

                is_red_flag = all(getattr(m, "is_red_flag", not getattr(m, "api_has_recent_tax_invoice", False)) for m in members_models)
                total_orders = sum(getattr(m, "portfolio_total_orders", 0) for m in members_models)
                total_value = sum(float(getattr(m, "portfolio_total_order_value", 0) or 0) for m in members_models)
                outstanding_sum = sum(
                    float(m.credit_profile.outstanding_balance or 0)
                    for m in members_models
                    if getattr(m, "credit_profile", None) and (m.credit_profile.outstanding_balance or 0) > 0
                )
                last_order_dates = [getattr(m, "portfolio_last_order_date", None) for m in members_models if getattr(m, "portfolio_last_order_date", None)]
                latest_order_date = max(last_order_dates).isoformat() if last_order_dates else None

                sp_name = members_models[0].salesperson.name if members_models[0].salesperson else "Unassigned"

                enriched_units.append({
                    "id": f"unit-{uid}",
                    "is_unit": True,
                    "unit_id": uid,
                    "name": unit_obj.name,
                    "assignedSalesperson": sp_name,
                    "members_count": len(members),
                    "members": members,
                    "is_red_flag": is_red_flag,
                    "portfolioStatus": "Inactive" if is_red_flag else "Active",
                    "status": "Inactive" if is_red_flag else "Active",
                    "total_orders": total_orders,
                    "totalOrders": total_orders,
                    "total_order_value": total_value,
                    "totalOrderValue": f"₹{total_value:,.2f}",
                    "outstandingPayment": f"₹{outstanding_sum:,.2f}" if outstanding_sum > 0 else "₹0.00",
                    "outstandingPaymentNum": outstanding_sum,
                    "last_order_date": latest_order_date,
                    "lastOrder": latest_order_date,
                })

            # Combined cards matching website
            all_cards = enriched_units + standalone_rows
            total_display = len(all_cards)

            active_count = sum(1 for x in all_cards if x.get("portfolioStatus") == "Active" or x.get("status") == "Active")
            inactive_count = sum(1 for x in all_cards if x.get("portfolioStatus") == "Inactive" or x.get("status") == "Inactive")
            due_accounts = sum(1 for x in all_cards if (x.get("outstandingPaymentNum") or 0) > 0)
            no_due_accounts = total_display - due_accounts
            total_exposure = sum(float(x.get("outstandingPaymentNum") or 0) for x in all_cards)

            stats = {
                "total_accounts": total_display,
                "raw_total_accounts": len(raw_customers),
                "active_clients": active_count,
                "inactive_dormant": inactive_count,
                "due_accounts": due_accounts,
                "no_due_accounts": no_due_accounts,
                "total_exposure": float(total_exposure),
            }

            status_param = (request.query_params.get("status") or "").strip().lower()
            if status_param in ("active", "inactive"):
                all_cards = [
                    x for x in all_cards
                    if (x.get("portfolioStatus") or x.get("status") or "").lower() == status_param
                ]

            balance_param = (request.query_params.get("balance") or "").strip().lower()
            if balance_param == "with_dues":
                all_cards = [x for x in all_cards if float(x.get("outstandingPaymentNum") or 0) > 0]
            elif balance_param == "no_dues":
                all_cards = [x for x in all_cards if float(x.get("outstandingPaymentNum") or 0) <= 0]

            filtered_total = len(all_cards)
            page_size = int(request.query_params.get("page_size", 50)) if str(request.query_params.get("page_size", "")).isdigit() else 50
            page_num = int(request.query_params.get("page", 1)) if str(request.query_params.get("page", "")).isdigit() else 1
            offset = (page_num - 1) * page_size
            paged_cards = all_cards[offset : offset + page_size]

            all_units_qs = CustomerUnit.objects.all().order_by("name")
            all_units_data = [
                {"id": u.pk, "name": u.name, "salesperson": u.salesperson.name if u.salesperson else None}
                for u in all_units_qs
            ]

            total_pages = (filtered_total + page_size - 1) // page_size if filtered_total > 0 else 1
            return Response({
                "rows": paged_cards,
                "all_units": all_units_data,
                "units_count": len(enriched_units),
                "standalone_count": len(standalone_rows),
                "total_display": filtered_total,
                "total_count": filtered_total,
                "salespersons": sp_names,
                "stats": stats,
                "page": page_num,
                "page_size": page_size,
                "total_pages": total_pages,
                "has_next": (offset + page_size) < filtered_total,
                "has_prev": page_num > 1,
            })

        if tool == "payment-followups":
            if not _has_customer_permission(request.user, "payment.view"):
                raise PermissionDenied("Payment follow-up access is not enabled for this account.")
            qs = CustomerVoucherStatus.objects.filter(
                Q(is_unpaid=True) | Q(is_partially_paid=True),
                pk__in=_payment_scope(request.user, "payment.view").values("pk"),
            ).select_related(
                "customer", "customer__salesperson", "customer__credit_profile",
                "voucher", "payment_thread",
            ).prefetch_related(
                "payment_thread__remarks__created_by",
                "payment_thread__expected_date_history__set_by",
                "payment_thread__ticket_events__performed_by",
            ).order_by("customer__name", "voucher_date")

            today = timezone.localdate()
            rows = []
            for row in qs[:300]:
                thread = getattr(row, "payment_thread", None)
                credit_days = (
                    row.customer.credit_profile.credit_period_days
                    if hasattr(row.customer, "credit_profile") and row.customer.credit_profile
                    else 7
                )
                days_elapsed = row.credit_days_elapsed or 0
                if row.is_credit_period_crossed:
                    credit_status = f"Crossed by {days_elapsed} days"
                else:
                    credit_status = f"{max(credit_days - days_elapsed, 0)} days remaining"

                remarks_list = []
                expected_list = []
                ticket_events = []
                ticket_status = "OPEN"
                if thread:
                    ticket_status = thread.ticket_status or "OPEN"
                    for r in thread.remarks.all().order_by("-created_at"):
                        remarks_list.append({
                            "id": r.id,
                            "text": r.remark,
                            "user": r.created_by.username if r.created_by else "Unknown",
                            "time": r.created_at.strftime("%d %b %H:%M"),
                        })
                    for e in thread.expected_date_history.all().order_by("-created_at"):
                        expected_list.append({
                            "id": e.id,
                            "date": str(e.expected_date),
                            "user": e.set_by.username if e.set_by else "Unknown",
                            "time": e.created_at.strftime("%d %b %Y %H:%M"),
                        })
                    for ev in thread.ticket_events.all().order_by("-performed_at"):
                        ticket_events.append({
                            "id": ev.id,
                            "event_type": ev.event_type,
                            "user": ev.performed_by.username if ev.performed_by else "Unknown",
                            "time": ev.performed_at.strftime("%d %b %Y %H:%M") if ev.performed_at else "",
                        })

                rows.append({
                    "id": row.id,
                    "voucher_status_id": row.id,
                    "customer": row.customer.name,
                    "customer_id": row.customer_id,
                    "state": row.customer.state or "",
                    "salesperson": row.customer.salesperson.name if row.customer.salesperson else "Unassigned",
                    "sp": row.customer.salesperson.name if row.customer.salesperson else "Unassigned",
                    "invoice": row.voucher.voucher_number if row.voucher else "",
                    "voucher": row.voucher.voucher_number if row.voucher else "",
                    "date": row.voucher_date.strftime("%d-%m-%Y") if row.voucher_date else "",
                    "amount": str(row.voucher_amount or 0),
                    "total": row.voucher_amount or 0,
                    "unpaid": str(row.unpaid_amount or 0),
                    "pending": row.unpaid_amount or 0,
                    "overdue": bool(row.is_credit_period_crossed),
                    "is_credit_period_crossed": bool(row.is_credit_period_crossed),
                    "credit_days_elapsed": days_elapsed,
                    "credit_period": credit_days,
                    "credit_status": credit_status,
                    "credit": credit_status,
                    "ticket_status": ticket_status,
                    "remarks": remarks_list,
                    "remarks_count": len(remarks_list),
                    "latest_remark_text": remarks_list[0]["text"] if remarks_list else None,
                    "latest_remark_user": remarks_list[0]["user"] if remarks_list else None,
                    "latest_remark_time": remarks_list[0]["time"] if remarks_list else None,
                    "expected_dates": expected_list,
                    "latest_expected_date": expected_list[0]["date"] if expected_list else None,
                    "latest_expected_user": expected_list[0]["user"] if expected_list else None,
                    "latest_expected_time": expected_list[0]["time"] if expected_list else None,
                    "ticket_events": ticket_events,
                })
            return Response(rows)

        if tool == "monthly-sales":
            if not _has_customer_permission(request.user, "customer.view", "customer.view_all", "payment.view"):
                raise PermissionDenied("Monthly sales access is not enabled for this account.")
            month = request.query_params.get("month", date.today().strftime("%Y-%m"))
            try:
                year, month_num = (int(x) for x in month.split("-", 1))
                start = date(year, month_num, 1)
                end = date(year, month_num, monthrange(year, month_num)[1])
            except (ValueError, TypeError):
                return Response({"error": "month must use YYYY-MM format"}, status=400)
            permitted_statuses = _payment_scope(request.user, "customer.view", "customer.view_all", "payment.view")
            base_qs = permitted_statuses.filter(
                voucher_type__iexact="TAX INVOICE", voucher_date__range=(start, end)
            ).select_related("customer", "voucher", "sold_by").order_by("voucher_date", "customer__name")
            is_unrestricted = (
                request.user.is_superuser
                or request.user.is_staff
                or is_admin(request.user)
                or is_finance(request.user)
                or can(request.user, "customer.view_all")
            )
            if is_unrestricted:
                sp_qs = SalesPerson.objects.all().order_by("name")
            else:
                from access_control.roles import get_accessible_salesperson_ids
                accessible_ids = get_accessible_salesperson_ids(request.user)
                if accessible_ids is not None:
                    sp_qs = SalesPerson.objects.filter(id__in=accessible_ids).order_by("name")
                else:
                    sp_qs = SalesPerson.objects.filter(user=request.user).order_by("name")
            salespersons = [
                {"id": sp.id, "name": sp.name}
                for sp in sp_qs
            ]
            selected_salesperson = (request.query_params.get("salesperson") or "").strip()
            status_qs = base_qs
            if selected_salesperson and selected_salesperson.lower() != "all":
                status_qs = status_qs.filter(sold_by_id=selected_salesperson)

            from tally_voucher.models import VoucherStockItem
            voucher_ids = status_qs.values_list("voucher_id", flat=True)
            stock_items = VoucherStockItem.objects.filter(voucher_id__in=voucher_ids).select_related(
                "voucher", "item"
            ).order_by("voucher__date", "voucher_id", "id")
            status_by_voucher = {item.voucher_id: item for item in status_qs}
            rows = []
            total = 0
            counted_vouchers = set()
            for line in stock_items:
                vs = status_by_voucher.get(line.voucher_id)
                if not vs:
                    continue
                if line.voucher_id not in counted_vouchers:
                    party_row = line.voucher.rows.filter(ledger__iexact=line.voucher.party_name).first()
                    total += party_row.amount if party_row else (vs.voucher_amount or 0)
                    counted_vouchers.add(line.voucher_id)
                rows.append({
                    "id": f"{line.voucher_id}-{line.pk}",
                    "date": line.voucher.date,
                    "customer": line.voucher.party_name,
                    "voucher": line.voucher.voucher_number,
                    "product": line.item.name if line.item else "",
                    "quantity": line.quantity,
                    "amount": str(line.amount or 0),
                    "status": "paid" if vs.is_fully_paid or (vs.unpaid_amount or 0) == 0 else "pending",
                })
            return Response({
                "rows": rows,
                "total": str(total),
                "month": start.strftime("%Y-%m"),
                "salespersons": salespersons,
            })

        if tool == "cross-selling":
            if not _has_customer_permission(request.user, "customer.view"):
                raise PermissionDenied("Cross-Selling Matrix access is not enabled for this account.")
            from .views import (
                CROSS_SELLING_CATEGORIES, get_cross_selling_mobile_dataset,
                get_cross_selling_user_permissions, filter_cross_selling_customers,
                compute_cross_selling_stats,
            )
            category_names = {item["id"]: item["name"] for item in CROSS_SELLING_CATEGORIES}
            permissions = get_cross_selling_user_permissions(request.user)
            dataset = get_cross_selling_mobile_dataset()
            base_accessible, visible_items = filter_cross_selling_customers(dataset["customers"], permissions)

            salesperson_filter = request.query_params.get("salesperson", "").strip().casefold()
            if salesperson_filter and salesperson_filter != "all salespeople":
                visible_items = [
                    item for item in visible_items
                    if (item["customer"].salesperson.name if item["customer"].salesperson else "Unassigned").casefold()
                    == salesperson_filter
                    or str(getattr(item["customer"], "salesperson_id", "")) == salesperson_filter
                ]
                stats = compute_cross_selling_stats(visible_items)
            else:
                stats = compute_cross_selling_stats(base_accessible)

            search_query = request.query_params.get("q", "").strip().casefold()
            if search_query:
                visible_items = [
                    item for item in visible_items
                    if any(search_query in str(value or "").casefold() for value in (
                        item["customer"].name,
                        item["customer"].phone,
                        item["customer"].state,
                        item["customer"].district,
                        getattr(item["customer"], "city", "") or getattr(item["customer"], "district", ""),
                        item["customer"].salesperson.name if item["customer"].salesperson else "Unassigned",
                    ))
                ]

            missing_filter = request.query_params.get("missing_cat", "").strip().casefold()
            if missing_filter and missing_filter != "all missing categories":
                missing_id = next(
                    (key for key, name in category_names.items() if key == missing_filter or name.casefold() == missing_filter),
                    missing_filter,
                )
                visible_items = [item for item in visible_items if missing_id in item["missing_cat_ids"]]

            score_filter = request.query_params.get("score", "").strip()
            if score_filter.isdigit():
                score = int(score_filter)
                visible_items = [item for item in visible_items if item["bought_count"] == score]

            try:
                page_size = max(1, min(50, int(request.query_params.get("page_size", 25))))
            except (TypeError, ValueError):
                page_size = 25
            paginator = PageNumberPagination()
            paginator.page_size = page_size
            paginator.page_size_query_param = None
            paged_items = paginator.paginate_queryset(visible_items, request, view=self)
            customer_ids = [item["customer"].pk for item in paged_items]

            remark_counts = {
                entry["customer_id"]: entry["total"]
                for entry in CrossSellingRemark.objects.filter(customer_id__in=customer_ids)
                .values("customer_id")
                .annotate(total=Count("id"))
            }
            remarks_by_customer = {}
            for remark in CrossSellingRemark.objects.filter(customer_id__in=customer_ids).select_related(
                "salesperson"
            ).order_by("customer_id", "-created_at"):
                customer_remarks = remarks_by_customer.setdefault(remark.customer_id, [])
                if len(customer_remarks) < 2:
                    customer_remarks.append({
                        "id": remark.pk,
                        "salesperson": remark.salesperson.name if remark.salesperson else "System",
                        "text": remark.remark,
                        "created_at": remark.created_at.strftime("%d %b %Y, %I:%M %p") if remark.created_at else "",
                    })

            rows = []
            for item in paged_items:
                customer = item.get("customer")
                if customer:
                    checklist_data = []
                    for chk in item.get("checklist_items", []):
                        checklist_data.append({
                            "category_id": chk.get("category_id"),
                            "category_name": chk.get("category_name"),
                            "bought": bool(chk.get("bought")),
                            "product_name": chk.get("product_name", ""),
                            "total_qty": chk.get("total_qty", 0),
                            "total_amt": chk.get("total_amt", 0),
                        })

                    vouchers_data = [
                        {
                            "id": voucher.get("id"),
                            "number": voucher.get("number"),
                            "date": voucher.get("date").isoformat() if hasattr(voucher.get("date"), "isoformat") else str(voucher.get("date", "")),
                            "is_recent": bool(voucher.get("is_recent")),
                            "is_overdue": bool(voucher.get("is_overdue")),
                        }
                        for voucher in item.get("vouchers", [])
                    ]

                    rows.append({
                        "id": customer.pk,
                        "customer": customer.name,
                        "customer_id": customer.pk,
                        "city": customer.district or getattr(customer, "city", "") or "",
                        "state": customer.state or "",
                        "phone": customer.phone or "",
                        "salesperson": customer.salesperson.name if customer.salesperson else "Unassigned",
                        "is_active": bool(item.get("is_active")),
                        "bought": item.get("bought_count", 0),
                        "bought_count": item.get("bought_count", 0),
                        "missing": [category_names.get(key, key) for key in item.get("missing_cat_ids", [])],
                        "missing_cat_ids": item.get("missing_cat_ids", []),
                        "checklist": checklist_data,
                        "vouchers": vouchers_data,
                        "remarks": remarks_by_customer.get(customer.pk, []),
                        "remark_count": remark_counts.get(customer.pk, 0),
                    })

            sp_names = sorted(list(set(
                p.name for p in permissions.get("allowed_salespersons", [])
                if p and p.name and p.name.strip().lower() not in EXCLUDED_SALESPERSON_NAMES_SET
            )))

            return Response({
                "rows": rows,
                "stats": stats,
                "salespersons": sp_names,
                "page": paginator.page.number,
                "page_size": page_size,
                "total_count": paginator.page.paginator.count,
                "total_pages": paginator.page.paginator.num_pages,
                "has_next": paginator.page.has_next(),
                "has_prev": paginator.page.has_previous(),
            })

        if tool in {"my-incentives", "rsm-incentives", "sales-head-incentives", "admin-incentive-control"}:
            from datetime import date
            from django.test import RequestFactory
            month = request.query_params.get("month_picker") or date.today().strftime("%Y-%m")

            def website_context(view_class, **query):
                website_request = RequestFactory().get("/", {"month_picker": month, **query})
                website_request.user = request.user
                website_view = view_class()
                website_view.setup(website_request)
                return website_view.get_context_data()

            allowed = is_admin(request.user) or request.user.is_staff or request.user.is_superuser or self._has_role(request.user, "sales_head", "business", "admin") or can(request.user, "*") or can(request.user, "incentive.view_all")
            if tool == "my-incentives":
                # Use the website calculator as the source of truth. It applies
                # the same employee identity, month, product rules and payment
                # logic without requiring pre-created payout ledger rows.
                from incentive_calculator.views import ASMIncentiveCalculatorPaidOnlyView

                requested_sp = request.query_params.get("salesperson")
                start_date = (request.query_params.get("start_date") or "").strip()
                end_date = (request.query_params.get("end_date") or "").strip()
                extra_query = {}
                if requested_sp:
                    extra_query["salesperson"] = requested_sp
                if start_date and end_date:
                    extra_query["start_date"] = start_date
                    extra_query["end_date"] = end_date
                context = website_context(ASMIncentiveCalculatorPaidOnlyView, **extra_query)
                rows = [{
                    "id": f"{row.get('voucher_id')}-{index}",
                    "date": row["date"].isoformat() if hasattr(row.get("date"), "isoformat") else str(row.get("date", "")),
                    "customer": row.get("customer", ""),
                    "voucher": row.get("voucher_no", ""),
                    "product": row.get("product", ""),
                    "quantity": str(row.get("quantity", 0)),
                    "amount": str(row.get("amount", 0)),
                    "paid": bool(row.get("is_fully_paid")),
                    "has_incentive": bool(row.get("has_incentive")),
                    "is_trigger_on": bool(row.get("is_trigger_on", True)),
                    "is_above_msp": bool(row.get("is_above_msp", True)),
                } for index, row in enumerate(context.get("rows", []))]
                product_totals = context.get("product_totals", {})
                salespersons_list = context.get("salespersons") or []
                selected_sp = context.get("selected_salesperson")
                arrears_list = context.get("historical_arrears_list") or []

                return Response({
                    "rows": rows,
                    "month": month,
                    "selected_salesperson": {
                        "id": getattr(selected_sp, "id", None),
                        "name": getattr(selected_sp, "name", ""),
                    } if selected_sp else None,
                    "salespersons": [
                        {"id": sp.id, "name": sp.name}
                        for sp in salespersons_list
                    ],
                    "summary": {
                        "potential": str(context.get("grand_total_incentive", 0)),
                        "payable": str(context.get("payable_incentive", 0)),
                        "pending": str(context.get("unpayable_incentive", 0)),
                        "total_sales": str(context.get("total_sales", 0)),
                        "arrears_total": str(context.get("total_arrears_amount", 0)),
                        "grand_payable": str(context.get("grand_payable_including_arrears", context.get("payable_incentive", 0))),
                    },
                    "products": [{
                        "name": name,
                        "quantity": str(values.get("paid_qty", 0)),
                        "rate": str(values.get("rate", 0)),
                        "potential": str(values.get("potential_payout", 0)),
                        "payable": str(values.get("ready_payout", 0)),
                    } for name, values in product_totals.items()],
                    "arrears": [{
                        "voucher": arr.get("voucher_no", ""),
                        "date": arr["date"].isoformat() if hasattr(arr.get("date"), "isoformat") else str(arr.get("date", "")),
                        "customer": arr.get("customer", ""),
                        "product": arr.get("product", ""),
                        "quantity": str(arr.get("quantity", 0)),
                        "amount": str(arr.get("earning", 0)),
                    } for arr in arrears_list],
                    "category_summary": context.get("category_summary", {}),
                })
            elif tool == "rsm-incentives":
                can_rsm = (
                    request.user.is_superuser
                    or is_admin(request.user)
                    or can(request.user, "incentive.view_all")
                    or can(request.user, "incentive.view_team")
                    or getattr(request.user, "is_accountant", False)
                    or request.user.groups.filter(name="Accountant").exists()
                    or self._has_role(request.user, "rsm", "sales_head", "admin")
                )
                if not can_rsm:
                    return Response({"error": "Team incentive access is not available for this account."}, status=403)
                from incentive_calculator.views import RSMTeamIncentiveDashboardView
                from customer_dashboard.models import SalesPerson as DashboardSalesPerson

                requested_rsm = request.query_params.get("rsm")
                linked_salesperson = DashboardSalesPerson.objects.filter(user=request.user).first()
                if not requested_rsm and linked_salesperson:
                    requested_rsm = str(linked_salesperson.pk)
                context = website_context(RSMTeamIncentiveDashboardView, **({"rsm": requested_rsm} if requested_rsm else {}))
                allowed_rsms = context.get("rsms")
                team_rows = []
                team_report_data = []
                for asm in context.get("team_report", []):
                    asm_items = []
                    for item in asm.get("items", []):
                        item_obj = {
                            "name": item.get("name", ""),
                            "quantity": str(item.get("qty", 0)),
                            "asm_incentive": str(item.get("asm_incentive", 0)),
                            "rsm_incentive": str(item.get("rsm_incentive", 0)),
                            "paid": bool(item.get("is_paid")),
                            "trigger_on": bool(item.get("is_trigger_on")),
                        }
                        asm_items.append(item_obj)
                        team_rows.append({
                            "id": f"{asm['asm_name']}-{len(team_rows)}",
                            "employee": asm["asm_name"],
                            "product": item.get("name", ""),
                            "quantity": str(item.get("qty", 0)),
                            "asm_incentive": str(item.get("asm_incentive", 0)),
                            "rsm_incentive": str(item.get("rsm_incentive", 0)),
                            "paid": bool(item.get("is_paid")),
                            "trigger_on": bool(item.get("is_trigger_on")),
                        })
                    team_report_data.append({
                        "asm_name": asm.get("asm_name", ""),
                        "total_sheets": str(asm.get("total_sheets", 0)),
                        "asm_categories": asm.get("asm_categories", {}),
                        "asm_paid": str(asm.get("asm_paid", 0)),
                        "asm_pending": str(asm.get("asm_pending", 0)),
                        "asm_triggered_off": str(asm.get("asm_triggered_off", 0)),
                        "rsm_paid": str(asm.get("rsm_paid", 0)),
                        "rsm_pending": str(asm.get("rsm_pending", 0)),
                        "rsm_triggered_off": str(asm.get("rsm_triggered_off", 0)),
                        "items": asm_items,
                    })

                return Response({
                    "rows": team_rows,
                    "month": month,
                    "rsm": getattr(context.get("selected_rsm"), "name", ""),
                    "rsm_id": getattr(context.get("selected_rsm"), "pk", None),
                    "rsms": [{"id": person.pk, "name": person.name} for person in allowed_rsms] if allowed_rsms is not None else [],
                    "summary": {
                        "potential": str(context.get("grand_rsm_potential", 0)),
                        "payable": str(context.get("grand_rsm_paid", 0)),
                        "pending": str(context.get("grand_rsm_pending", 0)),
                        "blocked": str(context.get("grand_rsm_triggered_off", 0)),
                    },
                    "team_report": team_report_data,
                    "team_category_summary": context.get("team_category_summary", {}),
                })

            elif tool == "sales-head-incentives":
                can_sh = (
                    allowed
                    or self._has_role(request.user, "sales_head", "business", "admin")
                    or request.user.is_staff
                    or request.user.is_superuser
                    or is_admin(request.user)
                    or can(request.user, "*")
                    or can(request.user, "incentive.view_all")
                )
                if not can_sh:
                    return Response({"error": "Administrator / Sales Head access required."}, status=403)

                # Keep mobile Sales Head Incentives in sync with the website.
                from incentive_calculator.views import SalesHeadDashboardView

                context = website_context(SalesHeadDashboardView)
                rows = []
                report_data = []
                for salesperson_report in context.get("report", []):
                    sp_items = []
                    for item in salesperson_report.get("items", []):
                        item_dict = {
                            "customer": item.get("customer", ""),
                            "product": item.get("product", ""),
                            "date": item["date"].isoformat() if hasattr(item.get("date"), "isoformat") else str(item.get("date", "")),
                            "quantity": str(item.get("qty", 0)),
                            "asm_incentive": str(item.get("asm", 0)),
                            "amount": str(item.get("head", 0)),
                            "status": item.get("status", "pending"),
                            "trigger": bool(item.get("trigger", True)),
                        }
                        sp_items.append(item_dict)
                        rows.append({
                            "id": len(rows) + 1,
                            "employee": salesperson_report.get("name", ""),
                            "role": salesperson_report.get("role", ""),
                            "customer": item.get("customer", ""),
                            "product": item.get("product", ""),
                            "date": item["date"].isoformat() if hasattr(item.get("date"), "isoformat") else str(item.get("date", "")),
                            "quantity": str(item.get("qty", 0)),
                            "asm_incentive": str(item.get("asm", 0)),
                            "amount": str(item.get("head", 0)),
                            "status": item.get("status", "pending"),
                        })
                    report_data.append({
                        "name": salesperson_report.get("name", ""),
                        "role": salesperson_report.get("role", ""),
                        "target": str(salesperson_report.get("target", 0)),
                        "rev": str(salesperson_report.get("rev", 0)),
                        "cats": salesperson_report.get("cats", {}),
                        "paid": str(salesperson_report.get("paid", 0)),
                        "pending": str(salesperson_report.get("pending", 0)),
                        "blocked": str(salesperson_report.get("blocked", 0)),
                        "asm_earned": str(salesperson_report.get("asm_earned", 0)),
                        "items": sp_items,
                    })

                totals = context.get("totals", {})
                return Response({
                    "rows": rows,
                    "month": context.get("month_picker", month),
                    "display_month": context.get("display_month", ""),
                    "sh_name": context.get("sh_name", "Sales Head"),
                    "cats": context.get("cats", {}),
                    "report": report_data,
                    "summary": {
                        "potential": str(totals.get("potential", 0)),
                        "payable": str(totals.get("payable", 0)),
                        "pending": str(totals.get("pending", 0)),
                        "blocked": str(totals.get("blocked", 0)),
                    },
                })

            elif tool == "admin-incentive-control":
                can_ctrl = (
                    request.user.is_superuser
                    or request.user.is_staff
                    or is_admin(request.user)
                    or can(request.user, "*")
                    or can(request.user, "incentive.manage_payout")
                    or can(request.user, "incentive.manage_config")
                    or self._has_role(request.user, "admin", "accounts_operations", "finance", "business")
                )
                if not can_ctrl:
                    return Response({"error": "Admin / Accounts payout permission required."}, status=403)

                from incentive_calculator.views import ASMIncentivePaidUnpaidView

                requested_sp = request.query_params.get("salesperson")
                context = website_context(
                    ASMIncentivePaidUnpaidView,
                    **({"salesperson": requested_sp} if requested_sp else {}),
                )
                rows = [{
                    "id": f"{row.get('voucher_id')}-{index}",
                    "voucher_id": row.get("voucher_id"),
                    "date": row["date"].isoformat() if hasattr(row.get("date"), "isoformat") else str(row.get("date", "")),
                    "customer": row.get("customer", ""),
                    "voucher": row.get("voucher_no", ""),
                    "product": row.get("product", ""),
                    "quantity": str(row.get("quantity", 0)),
                    "amount": str(row.get("amount", 0)),
                    "paid": bool(row.get("is_fully_paid")),
                    "payout_done": bool(row.get("payout_done")),
                    "has_incentive": bool(row.get("has_incentive")),
                    "is_trigger_on": bool(row.get("is_trigger_on", True)),
                    "is_above_msp": bool(row.get("is_above_msp", True)),
                } for index, row in enumerate(context.get("rows", []))]

                salespersons_list = context.get("salespersons") or []
                selected_sp = context.get("selected_salesperson")
                arrears_list = context.get("arrears_list") or []

                return Response({
                    "rows": rows,
                    "month": context.get("month_picker", month),
                    "selected_salesperson": {
                        "id": getattr(selected_sp, "id", None),
                        "name": getattr(selected_sp, "name", ""),
                    } if selected_sp else None,
                    "salespersons": [
                        {"id": s.id, "name": s.name}
                        for s in salespersons_list
                    ],
                    "arrears": [
                        {"month": a.get("month", ""), "amount": str(a.get("amount", 0))}
                        for a in arrears_list
                    ],
                    "summary": {
                        "potential": str(context.get("grand_potential", 0)),
                        "payable": str(context.get("payout_ready", 0)),
                        "pending": str(context.get("current_month_pending", 0)),
                        "arrears": str(context.get("total_arrears", 0)),
                        "total_sales": str(context.get("total_sales", 0)),
                        "dynamic_qty": str(context.get("dynamic_group_qty", 0)),
                        "dynamic_rate": str(context.get("dynamic_rate_used", 0)),
                    },
                })
            return Response([])

        if tool == "unassigned":
            from .services import get_unassigned_customers_queryset
            is_assigner = (
                request.user.is_superuser
                or request.user.is_staff
                or is_admin(request.user)
                or self._has_role(request.user, "admin", "superuser", "sales_head", "sales_mgr", "business", "business_manager", "buss_mgr")
                or _has_customer_permission(request.user, "customer.view_all")
            )
            if not is_assigner:
                raise PermissionDenied("Unassigned customer access requires customer.view_all permission.")
            unassigned_qs = get_unassigned_customers_queryset(request.query_params.get("search", ""))

            salespersons = [
                sp for sp in SalesPerson.objects.order_by("name").values("id", "name")
                if sp["name"] and sp["name"].strip().lower() not in EXCLUDED_SALESPERSON_NAMES_SET
            ]
            rows = [{
                "id": c.id,
                "name": c.name,
                "state": c.state or "",
                "district": c.district or "",
                "address": c.address or "",
                "phone": c.phone or "",
                "email": c.email or "",
            } for c in unassigned_qs[:200]]

            return Response({
                "rows": rows,
                "total_count": unassigned_qs.count(),
                "salespersons": salespersons,
            })

        if tool == "voucher-approvals":
            from .services import list_pending_voucher_claims, list_vouchers_for_month
            is_management = (
                request.user.is_staff
                or request.user.is_superuser
                or is_admin(request.user)
                or can(request.user, "voucher.approve")
            )
            if not is_management:
                return Response({"error": "Voucher approvals access is not enabled for this account."}, status=403)

            accessible_sp_ids = None

            month_param = (request.query_params.get("month") or request.query_params.get("month_picker") or "").strip()
            has_month = bool(month_param and month_param.lower() != "all" and "-" in month_param)

            if has_month:
                try:
                    qs = list_vouchers_for_month(month_param, accessible_salesperson_ids=accessible_sp_ids)
                except (TypeError, ValueError):
                    qs = list_pending_voucher_claims(salesperson=sp, accessible_salesperson_ids=accessible_sp_ids)
            else:
                qs = list_pending_voucher_claims(salesperson=sp, accessible_salesperson_ids=accessible_sp_ids)

            salespersons = [
                {"id": person.id, "name": person.name}
                for person in SalesPerson.objects.all().order_by("name")
            ]

            return Response({
                "rows": [
                    {
                        "id": row.id,
                        "customer": row.customer.name,
                        "customer_id": row.customer_id,
                        "assigned_salesperson": row.customer.salesperson.name if row.customer.salesperson else "Unassigned",
                        "sold_by_id": row.sold_by_id,
                        "sold_by_name": row.sold_by.name if row.sold_by else None,
                        "voucher": row.voucher.voucher_number if row.voucher else "",
                        "voucher_amount": float(row.voucher_amount) if row.voucher_amount is not None else 0.0,
                        "unpaid_amount": float(row.unpaid_amount) if row.unpaid_amount is not None else 0.0,
                        "requested_by": row.claim_requested_by.name if row.claim_requested_by else "",
                        "requested_by_id": row.claim_requested_by_id,
                        "date": str(row.voucher_date) if row.voucher_date else "",
                        "claim_status": row.claim_status,
                    }
                    for row in qs.order_by("-voucher_date")[:300]
                ],
                "salespersons": salespersons,
            })

        return Response({"error": "Unknown customer workspace tool."}, status=404)

    def post(self, request, tool):
        if tool == "payment-followups":
            if not _has_customer_permission(request.user, "payment.view"):
                raise PermissionDenied("Payment follow-up access is not enabled for this account.")
            vs_id = request.data.get("voucher_status_id") or request.data.get("id")
            if not vs_id:
                return Response({"error": "voucher_status_id is required"}, status=400)

            vs = get_object_or_404(CustomerVoucherStatus, id=vs_id)
            thread, _ = PaymentDiscussionThread.objects.get_or_create(voucher_status=vs)
            action = request.data.get("action", "remark")

            if action == "remark":
                remark_text = request.data.get("remark", "").strip()
                if not remark_text:
                    return Response({"error": "remark text is required"}, status=400)
                obj = PaymentRemark.objects.create(
                    thread=thread,
                    remark=remark_text,
                    created_by=request.user,
                )
                return Response({
                    "status": "ok",
                    "id": obj.id,
                    "text": remark_text,
                    "user": request.user.username,
                    "time": obj.created_at.strftime("%d %b %H:%M"),
                })

            elif action == "expected":
                exp_date = request.data.get("expected_date")
                if not exp_date:
                    return Response({"error": "expected_date is required"}, status=400)
                obj = PaymentExpectedDateHistory.objects.create(
                    thread=thread,
                    expected_date=exp_date,
                    set_by=request.user,
                )
                return Response({
                    "status": "ok",
                    "id": obj.id,
                    "date": str(exp_date),
                    "user": request.user.username,
                })

            elif action == "raise":
                thread.ticket_status = "RAISED"
                thread.raised_by = request.user
                thread.raised_at = timezone.now()
                thread.save()
                PaymentTicketEvent.objects.create(
                    thread=thread,
                    event_type="RAISED",
                    performed_by=request.user,
                )
                return Response({"status": "ok", "ticket_status": "RAISED"})

            elif action == "solve":
                thread.ticket_status = "SOLVED"
                thread.solved_by = request.user
                thread.solved_at = timezone.now()
                thread.save()
                PaymentTicketEvent.objects.create(
                    thread=thread,  
                    event_type="SOLVED",
                    performed_by=request.user,
                )
                return Response({"status": "ok", "ticket_status": "SOLVED"})

            return Response({"error": "Unknown payment follow-up action."}, status=400)

        if tool == "unassigned":
            from .services import assign_customers_to_salesperson
            is_allowed_assigner = (
                request.user.is_superuser
                or request.user.is_staff
                or is_admin(request.user)
                or self._has_role(request.user, "admin", "superuser", "business", "business_manager", "buss_mgr", "sales_head", "sales_mgr")
                or can(request.user, "customer.view_all")
            )
            if not is_allowed_assigner:
                raise PermissionDenied("Only Business Manager, Sales Head, or Admins can assign customers.")

            customer_id = request.data.get("customer_id")
            customer_ids = request.data.get("customer_ids")
            salesperson_id = request.data.get("salesperson_id")
            if not salesperson_id:
                return Response({"error": "salesperson_id is required"}, status=400)
            if not customer_id and not customer_ids:
                return Response({"error": "customer_id or customer_ids is required"}, status=400)

            salesperson, target_ids, updated_count = assign_customers_to_salesperson(
                customer_ids if customer_ids else [customer_id],
                salesperson_id,
            )

            return Response({
                "status": "ok",
                "customer_id": customer_id or (target_ids[0] if target_ids else None),
                "customer_ids": target_ids,
                "updated_count": updated_count,
                "salesperson": salesperson.name,
                "salesperson_id": salesperson.id,
            })

        if tool == "voucher-approvals":
            from .services import assign_voucher_sold_by, review_pending_voucher_claim
            is_management = (
                request.user.is_staff
                or request.user.is_superuser
                or is_admin(request.user)
                or can(request.user, "voucher.approve")
            )
            if not is_management:
                return Response({"error": "Permission denied."}, status=403)

            action = request.data.get("action")
            if action == "assign_sold_by" or "sold_by" in request.data:
                if not is_management:
                    return Response({"error": "Only management can directly assign Sold By."}, status=403)
                row = assign_voucher_sold_by(request.data.get("id"), request.data.get("sold_by"))
                return Response({
                    "success": True,
                    "id": row.pk,
                    "sold_by_id": row.sold_by_id,
                    "sold_by_name": row.sold_by.name if row.sold_by else None,
                    "claim_status": row.claim_status,
                })

            accessible_sp_ids = None
            if not is_management and sp:
                from access_control.roles import get_accessible_salesperson_ids
                accessible_sp_ids = get_accessible_salesperson_ids(request.user)

            try:
                row = review_pending_voucher_claim(
                    request.data.get("id"),
                    action,
                    reviewer_sp=sp,
                    accessible_sp_ids=accessible_sp_ids,
                    is_management=is_management,
                )
            except PermissionError as exc:
                return Response({"error": str(exc)}, status=403)
            except ValueError as exc:
                return Response({"error": str(exc)}, status=400)

            return Response({"success": True, "id": row.pk, "status": row.claim_status})

        if tool == "admin-incentive-control":
            can_ctrl = (
                request.user.is_superuser
                or request.user.is_staff
                or is_admin(request.user)
                or can(request.user, "*")
                or can(request.user, "incentive.manage_payout")
                or can(request.user, "incentive.manage_config")
                or self._has_role(request.user, "admin", "accounts_operations", "finance", "business")
            )
            if not can_ctrl:
                return Response({"error": "Admin / Accounts payout permission required."}, status=403)

            from calendar import monthrange
            from datetime import date
            from decimal import Decimal
            from django.utils import timezone as dj_tz
            from incentive_calculator.models import (
                CustomerIncentiveTrigger,
                IncentivePaymentStatus,
                ProductIncentive,
            )
            from incentive_calculator.views import ASMIncentivePaidUnpaidView, get_eligible_salespersons_qs
            from inventory.models import ProductPrice, VoucherStockItem

            action = str(request.data.get("action", "")).strip()
            selected_sp_id = request.data.get("salesperson")
            month_str = str(request.data.get("month_picker") or date.today().strftime("%Y-%m")).strip()
            voucher_id = request.data.get("voucher_id")

            try:
                rep_year, rep_month = map(int, month_str.split("-"))
            except (ValueError, TypeError):
                today_d = date.today()
                rep_year, rep_month = today_d.year, today_d.month

            month_start = date(rep_year, rep_month, 1)
            month_end = date(rep_year, rep_month, monthrange(rep_year, rep_month)[1])
            target_sp = get_eligible_salespersons_qs().filter(id=selected_sp_id).first() if selected_sp_id else None

            if action in ("bulk_pay", "bulk_unpay") and not target_sp:
                return Response({"error": "Please select a valid salesperson."}, status=400)

            rules = {r.product.name.strip().lower(): r for r in ProductIncentive.objects.select_related("product", "category").all()}
            gst_map = {p.product_id: p for p in ProductPrice.objects.only("product_id", "tax_rate")}
            blocked_ids = set(CustomerIncentiveTrigger.objects.filter(is_enabled=False).values_list("customer_id", flat=True))

            def compute_sp_vouchers(sp_obj):
                statuses = CustomerVoucherStatus.objects.filter(
                    sold_by=sp_obj,
                    voucher_type__iexact="TAX INVOICE",
                    voucher_date__range=[month_start, month_end],
                ).select_related("voucher")
                v_ids = list(statuses.values_list("voucher_id", flat=True))
                vs_map = {vs.voucher_id: vs for vs in statuses}
                items = VoucherStockItem.objects.filter(voucher_id__in=v_ids).select_related("item", "voucher")
                dyn_vol = Decimal("0.00")
                for it in items:
                    rl = rules.get(it.item.name.strip().lower())
                    vs = vs_map.get(it.voucher_id)
                    if rl and rl.has_dynamic_price and vs and vs.customer_id not in blocked_ids:
                        dyn_vol += it.quantity * rl.pack_size_multiplier
                v_inc = {}
                for it in items:
                    vs = vs_map.get(it.voucher_id)
                    if not vs or vs.customer_id in blocked_ids:
                        continue
                    amt, _ = ASMIncentivePaidUnpaidView.calculate_item_incentive(it, dyn_vol, rules, gst_map)
                    v_inc[it.voucher_id] = v_inc.get(it.voucher_id, Decimal("0.00")) + amt
                return vs_map, v_inc, dyn_vol

            if action == "pay_single":
                if not voucher_id:
                    return Response({"error": "voucher_id is required."}, status=400)
                vs = CustomerVoucherStatus.objects.filter(voucher_id=voucher_id).select_related("voucher", "sold_by").first()
                if not vs:
                    return Response({"error": f"Voucher #{voucher_id} not found."}, status=404)
                sp_obj = target_sp or vs.sold_by
                _, v_inc, dyn_vol = compute_sp_vouchers(sp_obj) if sp_obj else ({}, {}, Decimal("0.00"))
                amount = v_inc.get(vs.voucher_id)
                if amount is None:
                    v_items = VoucherStockItem.objects.filter(voucher_id=vs.voucher_id).select_related("item", "voucher")
                    amount = sum(
                        ASMIncentivePaidUnpaidView.calculate_item_incentive(vi, dyn_vol, rules, gst_map)[0]
                        for vi in v_items
                    ) if vs.customer_id not in blocked_ids else Decimal("0.00")
                IncentivePaymentStatus.objects.update_or_create(
                    voucher_status=vs,
                    defaults={
                        "is_paid_to_asm": True,
                        "paid_at": dj_tz.now(),
                        "paid_by": request.user,
                        "amount_frozen": amount,
                    },
                )
                return Response({"success": True, "action": "pay_single", "voucher_id": vs.voucher_id, "amount": str(amount)})

            if action == "unpay":
                if not voucher_id:
                    return Response({"error": "voucher_id is required."}, status=400)
                IncentivePaymentStatus.objects.filter(voucher_status__voucher_id=voucher_id).delete()
                return Response({"success": True, "action": "unpay", "voucher_id": voucher_id})

            if action == "bulk_pay":
                vs_map, v_inc, _ = compute_sp_vouchers(target_sp)
                paid_count = 0
                for v_id, vs in vs_map.items():
                    is_cust_paid = bool(vs.is_fully_paid or vs.unpaid_amount == 0)
                    if not is_cust_paid or vs.customer_id in blocked_ids:
                        continue
                    amt = v_inc.get(v_id, Decimal("0.00"))
                    if amt <= 0:
                        continue
                    IncentivePaymentStatus.objects.update_or_create(
                        voucher_status=vs,
                        defaults={
                            "is_paid_to_asm": True,
                            "paid_at": dj_tz.now(),
                            "paid_by": request.user,
                            "amount_frozen": amt,
                        },
                    )
                    paid_count += 1
                return Response({"success": True, "action": "bulk_pay", "paid_count": paid_count})

            if action == "bulk_unpay":
                statuses = CustomerVoucherStatus.objects.filter(
                    sold_by=target_sp,
                    voucher_type__iexact="TAX INVOICE",
                    voucher_date__range=[month_start, month_end],
                )
                deleted_count, _ = IncentivePaymentStatus.objects.filter(voucher_status__in=statuses).delete()
                return Response({"success": True, "action": "bulk_unpay", "deleted_count": deleted_count})

            return Response({"error": f"Unknown action '{action}'."}, status=400)

        if tool != "team-customers":
            return Response({"error": "This customer action is not available."}, status=404)
        user = request.user
        if not (user.is_superuser or user.is_staff or is_admin(user) or can(user, "customer.edit")):
            raise PermissionDenied("Customer edit access is not enabled for this account.")

        action = str(request.data.get("action", "")).strip().lower()

        # ── CREATE UNIT ──
        if action == "create_unit":
            unit_name = str(request.data.get("unit_name", "")).strip()
            if not unit_name:
                return Response({"error": "Unit name is required."}, status=400)
            cid = request.data.get("customer_id")
            sp_id = request.data.get("salesperson_id")
            customer = None
            salesperson = None
            if cid:
                customer = get_object_or_404(Customer, id=cid)
                salesperson = customer.salesperson
            if sp_id and not salesperson:
                salesperson = SalesPerson.objects.filter(id=sp_id).first()
            if not salesperson:
                salesperson = SalesPerson.objects.filter(user=user).first()

            unit, _ = CustomerUnit.objects.get_or_create(
                name=unit_name,
                salesperson=salesperson,
            )
            if customer:
                CustomerUnitMembership.objects.filter(customer=customer).delete()
                CustomerUnitMembership.objects.create(customer=customer, unit=unit)

            cids = request.data.get("customer_ids")
            if isinstance(cids, list):
                for add_cid in cids:
                    add_cust = Customer.objects.filter(id=add_cid).first()
                    if add_cust:
                        CustomerUnitMembership.objects.filter(customer=add_cust).delete()
                        CustomerUnitMembership.objects.create(customer=add_cust, unit=unit)

            return Response({
                "success": True,
                "unit_id": unit.pk,
                "unit_name": unit.name,
                "salesperson": unit.salesperson.name if unit.salesperson else None,
            })

        # ── ADD TO UNIT ──
        if action == "add_to_unit":
            unit_id = request.data.get("unit_id")
            cid = request.data.get("customer_id")
            if not unit_id or not cid:
                return Response({"error": "unit_id and customer_id are required."}, status=400)
            customer = get_object_or_404(Customer, id=cid)
            unit = get_object_or_404(CustomerUnit, id=unit_id)
            CustomerUnitMembership.objects.filter(customer=customer).delete()
            CustomerUnitMembership.objects.create(customer=customer, unit=unit)
            return Response({"success": True, "unit_id": unit.pk, "unit_name": unit.name, "customer_id": customer.pk})

        # ── LEAVE UNIT ──
        if action == "leave_unit":
            cid = request.data.get("customer_id")
            if not cid:
                return Response({"error": "customer_id is required."}, status=400)
            CustomerUnitMembership.objects.filter(customer_id=cid).delete()
            return Response({"success": True, "customer_id": cid})

        unit_id = request.data.get("unit_id")
        if not unit_id:
            return Response({"error": "unit_id is required."}, status=400)
        visible_customers = _customer_scope(user, "customer.view", "customer.view_all")
        editable_customers = _customer_scope(user, "customer.edit")
        unit = get_object_or_404(
            CustomerUnit.objects.filter(memberships__customer__in=visible_customers).distinct(),
            pk=unit_id,
        )
        member_ids = list(unit.memberships.values_list("customer_id", flat=True))
        if member_ids and editable_customers.filter(pk__in=member_ids).count() != len(member_ids):
            raise PermissionDenied("You can edit only units whose ledgers are inside your edit scope.")

        # ── RENAME UNIT ──
        if action == "rename_unit":
            name = str(request.data.get("unit_name", "")).strip()
            if not name:
                return Response({"error": "Enter a name for this customer unit."}, status=400)
            if len(name) > 255:
                return Response({"error": "Unit names can be up to 255 characters."}, status=400)
            if CustomerUnit.objects.filter(salesperson_id=unit.salesperson_id, name__iexact=name).exclude(pk=unit.pk).exists():
                return Response({"error": "This salesperson already has a customer unit with that name."}, status=400)
            unit.name = name
            unit.save(update_fields=["name", "updated_at"])
            return Response({"success": True, "unit_id": unit.pk, "unit_name": unit.name})

        # ── DELETE UNIT ──
        if action == "delete_unit":
            unit.delete()
            return Response({"success": True, "deleted": True})

        return Response({"error": "Unsupported customer unit action."}, status=400)

