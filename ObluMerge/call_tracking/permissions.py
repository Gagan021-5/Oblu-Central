"""
Custom permissions for the Call Tracer API.
"""

from rest_framework.permissions import BasePermission
from access_control.roles import is_admin, get_subordinate_salesperson_ids
from access_control.hierarchy import get_downline_user_ids
from access_control.services import can


class IsAdminRole(BasePermission):
    """
    Allows access to RBAC admins (or users with wildcard '*' / admin role assignment).
    """

    message = "Only administrative accounts may access this resource."

    def has_permission(self, request, view):
        return bool(
            request.user
            and request.user.is_authenticated
            and is_admin(request.user)
        )


class CanAccessCallTracking(BasePermission):
    """
    Allows any authenticated user to access call tracking endpoints;
    queryset & object visibility is strictly scoped by `_get_visible_call_users`:
      - Admins / org-wide `call_logs.view` -> all employees
      - Hierarchical managers -> self + downline employees
      - Regular employees -> self only
    """

    message = "Authentication required to access call tracking."

    def has_permission(self, request, view):
        return bool(request.user and request.user.is_authenticated)

