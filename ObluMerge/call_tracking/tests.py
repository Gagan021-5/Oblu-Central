from types import SimpleNamespace
from unittest.mock import patch

from django.test import SimpleTestCase
from django.utils import timezone
from rest_framework.test import APIRequestFactory, force_authenticate

from .models import CallLog, normalize_phone
from .serializers import CallLogItemSerializer, resolve_contact
from .views import CallLogSyncView


class NormalizePhoneTests(SimpleTestCase):
    def test_indian_numbers(self):
        expected = "+919876543210"
        for raw in [
            "9876543210",
            "09876543210",
            "+91 98765 43210",
            "919876543210",
            "0091-98765-43210",
            "+91 09876543210",
        ]:
            with self.subTest(raw=raw):
                self.assertEqual(normalize_phone(raw), expected)

    def test_sri_lankan_numbers(self):
        mobile_expected = "+94771234567"
        for raw in [
            "771234567",
            "0771234567",
            "077 123 4567",
            "+94 77 123 4567",
            "94771234567",
            "0094-77-123-4567",
            "+94 077 123 4567",
        ]:
            with self.subTest(raw=raw):
                self.assertEqual(normalize_phone(raw), mobile_expected)

        landline_expected = "+94112345678"
        for raw in [
            "112345678",
            "0112345678",
            "+94 11 234 5678",
            "0094112345678",
        ]:
            with self.subTest(raw=raw):
                self.assertEqual(normalize_phone(raw), landline_expected)

    def test_other_formats(self):
        self.assertEqual(normalize_phone("+1 415 555 2671"), "+14155552671")
        self.assertEqual(normalize_phone("+44 7911 123456"), "+447911123456")
        self.assertEqual(normalize_phone("Recorded Call"), "Recorded Call")
        self.assertEqual(normalize_phone("  "), "")


class WhatsAppSourceConsolidationTests(SimpleTestCase):
    def test_serializer_supports_sim_default_and_whatsapp_business(self):
        sim_ser = CallLogItemSerializer(
            data={
                "phone_number": "+919876543210",
                "call_type": "outgoing",
                "duration": 42,
                "timestamp": timezone.now().isoformat(),
            }
        )
        self.assertTrue(sim_ser.is_valid(), sim_ser.errors)
        self.assertEqual(sim_ser.validated_data["source"], "sim")
        self.assertEqual(sim_ser.validated_data["contact_label"], "")

        wa_ser = CallLogItemSerializer(
            data={
                "phone_number": "Dr Anvar",
                "contact_label": "Dr Anvar",
                "source": "whatsapp_business",
                "call_type": "incoming",
                "duration": 90,
                "timestamp": timezone.now().isoformat(),
            }
        )
        self.assertTrue(wa_ser.is_valid(), wa_ser.errors)
        self.assertEqual(wa_ser.validated_data["source"], "whatsapp_business")
        self.assertEqual(wa_ser.validated_data["contact_label"], "Dr Anvar")

    def test_resolve_contact_matches_phone_and_contact_label(self):
        lookup = {
            "customer_exact": {"+919876543210": "3 D Align"},
            "customer_tail": {"9876543210": "3 D Align"},
            "customer_by_name": {"dr anvar": "Dr Anvar"},
            "employee_exact": {"+919999988888": "Aman Verma"},
            "employee_tail": {"9999988888": "Aman Verma"},
            "employee_by_name": {"aman verma": "Aman Verma"},
        }
        self.assertEqual(
            resolve_contact("9876543210", lookup=lookup),
            ("customer", "3 D Align"),
        )
        self.assertEqual(
            resolve_contact("Dr Anvar", lookup=lookup, contact_label="Dr Anvar"),
            ("customer", "Dr Anvar"),
        )
        self.assertEqual(
            resolve_contact("Aman Verma", lookup=lookup, contact_label="Aman Verma"),
            ("employee", "Aman Verma"),
        )
        self.assertIn(("whatsapp_business", "WhatsApp Business"), CallLog.SOURCE_CHOICES)


class WhatsAppSyncViewUnitTests(SimpleTestCase):
    def test_sync_view_preserves_whatsapp_source_and_populates_normalized_phone(self):
        factory = APIRequestFactory()
        fake_user = SimpleNamespace(id=7, username="emp_wa_test", is_authenticated=True)
        now_iso = timezone.now().isoformat()
        req = factory.post(
            "/api/call-logs/sync/",
            {
                "call_logs": [
                    {
                        "phone_number": "+91 98765 43210",
                        "call_type": "outgoing",
                        "duration": 38,
                        "timestamp": now_iso,
                        "source": "whatsapp_business",
                        "contact_label": "",
                    },
                    {
                        "phone_number": "Dr Anvar",
                        "call_type": "incoming",
                        "duration": 15,
                        "timestamp": now_iso,
                        "source": "whatsapp_business",
                        "contact_label": "Dr Anvar",
                    },
                ]
            },
            format="json",
        )
        force_authenticate(req, user=fake_user)

        captured_instances = []

        def fake_bulk_create(instances, ignore_conflicts=True):
            captured_instances.extend(instances)
            return instances

        ser = CallLogItemSerializer(
            data={
                "phone_number": "+91 98765 43210",
                "call_type": "outgoing",
                "duration": 38,
                "timestamp": now_iso,
                "source": "whatsapp_business",
                "contact_label": "",
            }
        )
        self.assertTrue(ser.is_valid(), ser.errors)
        self.assertEqual(normalize_phone(ser.validated_data["phone_number"]), "+919876543210")

        with patch("call_tracking.views.CallLog") as mock_call_log_cls:
            mock_call_log_cls.objects.bulk_create.side_effect = fake_bulk_create
            resp = CallLogSyncView.as_view()(req)

        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual(resp.data["synced"], 2)
        self.assertEqual(mock_call_log_cls.call_count, 2)
        first_kwargs = mock_call_log_cls.call_args_list[0].kwargs
        self.assertEqual(first_kwargs["source"], "whatsapp_business")
        self.assertEqual(first_kwargs["normalized_phone"], "+919876543210")
        second_kwargs = mock_call_log_cls.call_args_list[1].kwargs
        self.assertEqual(second_kwargs["source"], "whatsapp_business")
        self.assertEqual(second_kwargs["contact_label"], "Dr Anvar")

    def test_legacy_business_calls_sync_defaults_to_whatsapp_business(self):
        factory = APIRequestFactory()
        fake_user = SimpleNamespace(id=9, username="emp_legacy_wa", is_authenticated=True)
        now_iso = timezone.now().isoformat()
        req = factory.post(
            "/api/business-calls/sync/",
            {
                "call_logs": [
                    {
                        "phone_number": "+919876543210",
                        "call_type": "missed",
                        "duration": 0,
                        "timestamp": now_iso,
                    }
                ]
            },
            format="json",
        )
        force_authenticate(req, user=fake_user)

        with patch("call_tracking.views.CallLog") as mock_call_log_cls:
            mock_call_log_cls.objects.bulk_create.side_effect = lambda objs, ignore_conflicts=True: objs
            resp = CallLogSyncView.as_view()(req, default_source="whatsapp_business")

        self.assertEqual(resp.status_code, 200, resp.data)
        self.assertEqual(resp.data["synced"], 1)
        kwargs = mock_call_log_cls.call_args_list[0].kwargs
        self.assertEqual(kwargs["source"], "whatsapp_business")


class CallLogAdminTracingTests(SimpleTestCase):
    def test_call_log_admin_exposes_recording_columns_and_filter(self):
        from django.contrib import admin
        from .admin import CallLogAdmin, HasRecordingFilter

        ma = CallLogAdmin(CallLog, admin.site)
        self.assertIn("recording_filename", ma.list_display)
        self.assertIn("storage_key", ma.list_display)
        self.assertIn(HasRecordingFilter, ma.list_filter)
        self.assertIn("audio_file", ma.search_fields)
        self.assertIn("recording_filename", ma.search_fields)

        with_audio = SimpleNamespace(audio_file=SimpleNamespace(name="call_recordings/Aman_Poddar/2026/12/2026-12-30/rec.m4a"))
        without_audio = SimpleNamespace(audio_file=None)
        self.assertEqual(ma.storage_key(with_audio), "call_recordings/Aman_Poddar/2026/12/2026-12-30/rec.m4a")
        self.assertEqual(ma.storage_key(without_audio), "-")

        # Verify HasRecordingFilter builds expected queryset filters
        from unittest.mock import MagicMock
        qs = MagicMock()
        qs.filter.return_value = qs
        qs.exclude.return_value = qs

        for val in ("yes", "no", "fallback", "dialer"):
            flt = HasRecordingFilter(None, {"has_recording": [val]}, CallLog, ma)
            flt.queryset(None, qs)
        self.assertEqual(qs.filter.call_count, 4)
        self.assertEqual(qs.exclude.call_count, 1)
