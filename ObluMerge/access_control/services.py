# access_control/services.py
from django.db.models import Q
from django.utils import timezone
from django.contrib.auth import get_user_model
from access_control.models import RolePermission, RoleAssignment
from access_control.hierarchy import get_accessible_user_ids
from access_control.roles import is_admin
from customer_dashboard.models import SalesPerson

User = get_user_model()


def _resolve_effective_permissions_uncached(user):
    """Resolves {permission_key: set_of_granted_scopes} for an authenticated user."""
    from access_control.roles import is_admin
    # 1. Superuser or Admin gets global access
    if user.is_superuser or is_admin(user):
        return {"*": {"all"}}

    # 2. Dynamic RBAC RoleAssignments take priority over legacy flags
    emp = getattr(user, "employee_profile", None)
    if emp is not None:
        now = timezone.now()
        active_assignments = RoleAssignment.objects.filter(
            employee=emp,
            is_active=True
        ).filter(
            Q(starts_at__isnull=True) | Q(starts_at__lte=now)
        ).filter(
            Q(ends_at__isnull=True) | Q(ends_at__gte=now)
        )

        role_ids = active_assignments.values_list("role_id", flat=True)
        role_perms = RolePermission.objects.filter(
            role_id__in=role_ids
        ).select_related("permission")

        perm_map = {}
        for rp in role_perms:
            key = rp.permission.permission_key
            perm_map.setdefault(key, set()).add(rp.default_scope)

        if perm_map:
            return perm_map

    # 3. Fallback for legacy accounts/finance users without dynamic RoleAssignments
    u_lower = user.username.lower()
    if getattr(user, "is_accountant", False) or u_lower in ["accounts", "accountant", "finance"]:
        return {
            "proforma.view": {"all"},
            "dispatch.queue": {"all"},
            "proforma.dispatch": {"all"},
            "product_tier.manage": {"all"},
            "product_price.view": {"all"},
            "stock.request": {"all"},
            "customer.view": {"all"},
            "payment.view": {"all"},
        }

    # 4. Fallback for legacy warehouse user
    if "warehouse" in u_lower:
        return {
            "proforma.dispatch": {"all"},
            "inventory.view": {"all"},
            "stock.request": {"all"},
        }

    # 5. Fallback for legacy salesperson/sales leadership without dynamic RoleAssignments
    sp = SalesPerson.objects.filter(user=user).first()
    u_role = getattr(user, "role", "").lower()
    if sp or any(r in u_role for r in ["sales", "head", "manager", "rsm", "asm", "rep"]) or u_lower in ["bhavya", "vibhuti", "vibhuti_panwar", "aman"]:
        is_head = any(r in u_role for r in ["head", "director", "gm", "general manager", "business manager"]) or u_lower in ["bhavya", "vibhuti", "vibhuti_panwar"]
        is_rsm_flag = any(r in u_role for r in ["rsm", "manager"]) or (sp and sp.team_members.exists())
        sales_scope = "all" if is_head else "team" if is_rsm_flag else "self"
        perm_dict = {
            "proforma.view": {sales_scope},
            "proforma.create": {sales_scope},
            "customer.view": {sales_scope},
            "customer.manage": {sales_scope},
            "lead.view": {sales_scope},
            "stock.request": {sales_scope},
            "product_price.view": {"all"},
            "payment.view": {sales_scope},
            "incentive.view_self": {"self"},
        }
        if is_head:
            perm_dict["incentive.view_all"] = {"all"}
            perm_dict["incentive.view_team"] = {"all"}
        elif is_rsm_flag:
            perm_dict["incentive.view_team"] = {"team"}
        return perm_dict

    return {}


def get_user_effective_permissions(user):
    """Returns {permission_key: set_of_granted_scopes} with request-level caching."""
    if not user or not user.is_authenticated:
        return {}

    if hasattr(user, "_effective_perms_cache"):
        return user._effective_perms_cache

    perms = _resolve_effective_permissions_uncached(user)
    user._effective_perms_cache = perms
    return perms


def get_object_owner_user_id(obj):
    """Accurately extracts the Django User ID owner from any model instance."""
    if not obj:
        return None
    if hasattr(obj, "user_id") and obj.user_id:
        return obj.user_id
    if hasattr(obj, "created_by_id") and obj.created_by_id:
        return obj.created_by_id

    # Handle models where created_by is stored as username string (ProformaInvoice / QuotationMaker)
    if hasattr(obj, "created_by") and isinstance(obj.created_by, str) and obj.created_by:
        owner_u = User.objects.filter(username=obj.created_by).values_list("id", flat=True).first()
        if owner_u:
            return owner_u

    if hasattr(obj, "salesperson") and obj.salesperson and obj.salesperson.user_id:
        return obj.salesperson.user_id

    if hasattr(obj, "customer") and obj.customer and obj.customer.salesperson and obj.customer.salesperson.user_id:
        return obj.customer.salesperson.user_id

    return None


def can(user, permission_key, obj=None):
    if not user or not user.is_authenticated:
        return False
    if user.is_superuser or is_admin(user):
        return True

    perms = get_user_effective_permissions(user)
    if "*" in perms:
        return True

    granted_scopes = perms.get(permission_key)
    if not granted_scopes:
        return False

    if obj is None or "all" in granted_scopes:
        return True

    owner_user_id = get_object_owner_user_id(obj)
    if not owner_user_id:
        return False

    if "self" in granted_scopes and owner_user_id == user.id:
        return True

    if "team" in granted_scopes:
        accessible_ids = get_accessible_user_ids(user)
        if owner_user_id in accessible_ids:
            return True

    return False

# access_control/services.py

def scope_queryset(user, permission_key, queryset):
    if not user.is_authenticated:
        return queryset.none()
    from access_control.roles import is_admin
    if user.is_superuser or getattr(user, "is_accountant", False) or is_admin(user):
        return queryset

    perms = get_user_effective_permissions(user)
    if "*" in perms:
        return queryset

    granted_scopes = perms.get(permission_key)
    if not granted_scopes:
        return queryset.none()

    if "all" in granted_scopes:
        return queryset

    model = queryset.model
    emp = getattr(user, "employee_profile", None)
    sp_profile = SalesPerson.objects.filter(user=user).first()

    union_filter = Q()

    # Helper to check if a field is a ForeignKey/relation or CharField
    def is_rel(field_name):
        try:
            return model._meta.get_field(field_name).is_relation
        except Exception:
            return False

    # =========================================================================
    # Scope Rule: SELF
    # =========================================================================
    if "self" in granted_scopes:
        self_q = Q()
        if hasattr(model, "created_by"):
            if is_rel("created_by"):
                self_q |= Q(created_by=user)
            else:
                self_q |= Q(created_by=user.username)
        if hasattr(model, "user"):
            self_q |= Q(user=user)
        if hasattr(model, "salesperson"):
            self_q |= Q(salesperson=sp_profile) if sp_profile else Q(salesperson__user=user)
        if hasattr(model, "customer"):
            self_q |= Q(customer__salesperson=sp_profile) if sp_profile else Q(customer__salesperson__user=user)
        union_filter |= self_q

    # =========================================================================
    # Scope Rule: TEAM
    # =========================================================================
    if "team" in granted_scopes:
        accessible_user_ids = get_accessible_user_ids(user)
        accessible_usernames = list(
            User.objects.filter(id__in=accessible_user_ids).values_list("username", flat=True)
        )

        team_sp_ids = []
        if sp_profile:
            team_sp_ids = list(SalesPerson.objects.filter(manager=sp_profile).values_list("id", flat=True))
            team_sp_ids.append(sp_profile.id)

        team_q = Q()
        if hasattr(model, "created_by"):
            # SAFE CHECK: Use IDs if ForeignKey, use Usernames if CharField
            if is_rel("created_by"):
                team_q |= Q(created_by_id__in=accessible_user_ids)
            else:
                team_q |= Q(created_by__in=accessible_usernames)

        if hasattr(model, "user"):
            team_q |= Q(user_id__in=accessible_user_ids) if is_rel("user") else Q(user__in=accessible_usernames)
        if hasattr(model, "salesperson"):
            team_q |= Q(salesperson__user_id__in=accessible_user_ids) | Q(salesperson_id__in=team_sp_ids)
        if hasattr(model, "customer"):
            team_q |= Q(customer__salesperson__user_id__in=accessible_user_ids) | Q(customer__salesperson_id__in=team_sp_ids)
        union_filter |= team_q

    # =========================================================================
    # Scope Rule: DEPARTMENT
    # =========================================================================
    if "department" in granted_scopes and emp and emp.department_id:
        if hasattr(model, "department"):
            union_filter |= Q(department=emp.department)

    # =========================================================================
    # Scope Rule: COMPANY
    # =========================================================================
    if "company" in granted_scopes and emp:
        if hasattr(model, "company"):
            allowed_cos = list(emp.managed_companies.values_list("id", flat=True))
            if emp.company_id:
                allowed_cos.append(emp.company_id)
            union_filter |= Q(company_id__in=allowed_cos)

    if not union_filter:
        return queryset.none()

    return queryset.filter(union_filter).distinct()