"""
Shared business-logic services for customer_dashboard.

Used by both Web HTML views (views.py) and Mobile DRF views (api_views.py)
so queries, RBAC scoping, and mutations stay identical across platforms.
"""

from django.db.models import Q
from django.shortcuts import get_object_or_404

from .models import Customer, CustomerVoucherStatus, SalesPerson


def list_vouchers_for_month(month: str, accessible_salesperson_ids=None):
    """Return TAX INVOICE CustomerVoucherStatus queryset for a YYYY-MM month."""
    if not month or "-" not in month:
        return CustomerVoucherStatus.objects.none()
    year_str, month_str = month.split("-", 1)
    qs = (
        CustomerVoucherStatus.objects.select_related(
            "customer",
            "customer__salesperson",
            "voucher",
            "sold_by",
            "claim_requested_by",
        )
        .filter(
            voucher_type__iexact="TAX INVOICE",
            voucher_date__year=int(year_str),
            voucher_date__month=int(month_str),
        )
    )
    if accessible_salesperson_ids is not None:
        qs = qs.filter(customer__salesperson_id__in=list(accessible_salesperson_ids))
    return qs.order_by("-voucher_date")


def list_pending_voucher_claims(salesperson=None, accessible_salesperson_ids=None):
    """Return PENDING voucher claim requests scoped to a salesperson or team."""
    qs = CustomerVoucherStatus.objects.select_related(
        "customer",
        "customer__salesperson",
        "voucher",
        "sold_by",
        "claim_requested_by",
    ).filter(claim_status="PENDING")
    if accessible_salesperson_ids is not None:
        qs = qs.filter(customer__salesperson_id__in=list(accessible_salesperson_ids))
    elif salesperson is not None:
        qs = qs.filter(customer__salesperson=salesperson)
    return qs.order_by("-voucher_date")


def assign_voucher_sold_by(cvs_id, sold_by_id):
    """
    Directly assign or clear Sold By (Incentive) on a CustomerVoucherStatus.
    Shared by Web AdminVoucherClaimManagementView and Mobile voucher-approvals.
    """
    cvs = get_object_or_404(CustomerVoucherStatus, pk=cvs_id)
    if sold_by_id in ("", None):
        cvs.sold_by = None
        cvs.claim_status = "NONE"
    else:
        sp = get_object_or_404(SalesPerson, pk=sold_by_id)
        cvs.sold_by = sp
        cvs.claim_status = "APPROVED"
    cvs.claim_requested_by = None
    cvs.save(update_fields=["sold_by", "claim_status", "claim_requested_by", "updated_at"])
    return cvs


def review_pending_voucher_claim(
    cvs_id,
    action: str,
    reviewer_sp=None,
    accessible_sp_ids=None,
    is_management: bool = False,
):
    """
    Approve or reject a PENDING voucher claim request.
    Raises PermissionError if the reviewer is outside allowed team scope.
    Raises ValueError if action is invalid.
    """
    if action not in {"approve", "reject"}:
        raise ValueError("action must be approve or reject")

    cvs = get_object_or_404(
        CustomerVoucherStatus.objects.select_related("customer", "claim_requested_by"),
        pk=cvs_id,
        claim_status="PENDING",
    )

    if not is_management:
        allowed_ids = set(accessible_sp_ids or [])
        if reviewer_sp is not None:
            allowed_ids.add(reviewer_sp.id)
        if cvs.customer.salesperson_id not in allowed_ids:
            raise PermissionError("You can only approve or reject claims for your own team's customers.")

    if action == "approve":
        cvs.sold_by = cvs.claim_requested_by
        cvs.claim_status = "APPROVED"
    else:
        cvs.claim_status = "REJECTED"

    cvs.claim_requested_by = None
    cvs.save(update_fields=["sold_by", "claim_status", "claim_requested_by", "updated_at"])
    return cvs


def get_unassigned_customers_queryset(search: str = ""):
    """Shared queryset for unassigned customers (salesperson is NULL)."""
    qs = Customer.objects.filter(salesperson__isnull=True).order_by("name")
    q = (search or "").strip()
    if q:
        qs = qs.filter(
            Q(name__icontains=q)
            | Q(state__icontains=q)
            | Q(district__icontains=q)
            | Q(phone__icontains=q)
        )
    return qs


def assign_customers_to_salesperson(customer_ids, salesperson_id):
    """Shared bulk/single customer assignment to a SalesPerson."""
    salesperson = get_object_or_404(SalesPerson, id=salesperson_id)
    target_ids = list(customer_ids)
    updated_count = Customer.objects.filter(id__in=target_ids).update(salesperson=salesperson)
    return salesperson, target_ids, updated_count
