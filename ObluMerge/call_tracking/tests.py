from django.test import SimpleTestCase

from .models import normalize_phone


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
