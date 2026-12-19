from types import SimpleNamespace
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import SimpleTestCase
from django.urls import resolve
from django.utils import timezone
from rest_framework.test import APIRequestFactory, force_authenticate

from .models import BusinessCallLog
from .serializers import BusinessCallSyncSerializer, resolve_business_contact
from .views import (
    BusinessCallListView,
    BusinessCallStatsView,
    BusinessCallSyncView,
    BusinessCallUserListView,
)


class BusinessCallsIsolationUnitTests(SimpleTestCase):
    def setUp(self):
        self.factory = APIRequestFactory()

    def test_urls_route_to_standalone_business_calls_views(self):
        self.assertEqual(resolve("/api/business-calls/sync/").func.view_class, BusinessCallSyncView)
        self.assertEqual(resolve("/api/business-calls/").func.view_class, BusinessCallListView)
        self.assertEqual(resolve("/api/business-calls/stats/").func.view_class, BusinessCallStatsView)
        self.assertEqual(resolve("/api/business-calls/stats/12/").func.view_class, BusinessCallStatsView)
        self.assertEqual(resolve("/api/business-calls/users/").func.view_class, BusinessCallUserListView)

    def test_non_admin_cannot_view_but_can_sync_business_calls(self):
        non_admin = get_user_model()(
            id=2, username="rep", is_superuser=False, is_staff=False
        )
        with patch("call_tracking.permissions.is_admin", return_value=False):
            for path, view_cls, method in [
                ("/api/business-calls/", BusinessCallListView, "get"),
                ("/api/business-calls/stats/", BusinessCallStatsView, "get"),
                ("/api/business-calls/users/", BusinessCallUserListView, "get"),
            ]:
                req = getattr(self.factory, method)(path, {}, format="json")
                force_authenticate(req, user=non_admin)
                resp = view_cls.as_view()(req)
                self.assertEqual(resp.status_code, 403, f"Expected 403 on {path}")

        with patch("business_calls.models.BusinessCallLog.objects.bulk_create", return_value=[object()]):
            sync_req = self.factory.post(
                "/api/business-calls/sync/",
                {
                    "call_logs": [
                        {
                            "phone_number": "+919876543210",
                            "call_type": "outgoing",
                            "duration": 30,
                            "timestamp": timezone.now().isoformat(),
                        }
                    ]
                },
                format="json",
            )
            force_authenticate(sync_req, user=non_admin)
            sync_resp = BusinessCallSyncView.as_view()(sync_req)
            self.assertEqual(sync_resp.status_code, 200)

    def test_serializer_accepts_whatsapp_contact_labels(self):
        ser = BusinessCallSyncSerializer(
            data={
                "call_logs": [
                    {
                        "phone_number": "Dr Anvar",
                        "contact_label": "Dr Anvar",
                        "call_type": "incoming",
                        "duration": 64,
                        "timestamp": timezone.now().isoformat(),
                    }
                ]
            }
        )
        self.assertTrue(ser.is_valid(), ser.errors)
        item = ser.validated_data["call_logs"][0]
        self.assertEqual(item["contact_label"], "Dr Anvar")

        # Isolated table check
        self.assertEqual(BusinessCallLog._meta.db_table, "business_call_logs")

    def test_resolve_contact_by_phone_and_contact_label(self):
        lookup = {
            "customer_exact": {"+919876543210": "3 D Align"},
            "customer_tail": {"9876543210": "3 D Align"},
            "customer_by_name": {"dr anvar": "Dr Anvar"},
            "employee_exact": {"+919999988888": "Aman Verma"},
            "employee_tail": {"9999988888": "Aman Verma"},
            "employee_by_name": {"aman verma": "Aman Verma"},
        }
        self.assertEqual(
            resolve_business_contact("9876543210", lookup=lookup),
            ("customer", "3 D Align"),
        )
        self.assertEqual(
            resolve_business_contact("Dr Anvar", lookup=lookup, contact_label="Dr Anvar"),
            ("customer", "Dr Anvar"),
        )
        self.assertEqual(
            resolve_business_contact("Aman Verma", lookup=lookup, contact_label="Aman Verma"),
            ("employee", "Aman Verma"),
        )
