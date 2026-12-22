from django.test import SimpleTestCase
from django.utils import timezone

from .models import CallLog, normalize_phone
from .serializers import CallLogItemSerializer, resolve_contact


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
