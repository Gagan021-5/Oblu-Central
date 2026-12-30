"""Regression tests for deleting Employee records via Django Admin."""

from datetime import date, time, timedelta
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from django.utils import timezone

from access_control.models import Role, RoleAssignment
from hrms.models import (
    AttendancePolicy,
    AttendanceRecord,
    Company,
    CompOffRecord,
    Department,
    Employee,
    EmployeeLeaveBalance,
    EmployeeLeaveBalanceLive,
    LeaveApplication,
    LeaveType,
)


@override_settings(
    STORAGES={
        "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
        "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
    }
)
class EmployeeAdminDeleteTests(TestCase):
    """Ensure Django Admin delete_selected works cleanly for Employee records."""

    def setUp(self):
        User = get_user_model()
        self.admin_user = User.objects.create_superuser(
            "admin-del-test", "admin-del@example.invalid", "pass1234"
        )
        self.company = Company.objects.create(name="TestCo")
        self.department = Department.objects.create(company=self.company, name="Sales")
        self.emp = Employee.objects.create(
            company=self.company,
            department=self.department,
            employee_code="EMP-TEST-01",
            first_name="Myke",
            last_name="Rollin",
            email="myke-del@example.invalid",
            date_of_joining=date(2026, 10, 26),
        )
        self.emp2 = Employee.objects.create(
            company=self.company,
            employee_code="OHCE-TEST-02",
            first_name="Joel",
            last_name="",
            email="joel-del@example.invalid",
            date_of_joining=date(2026, 10, 17),
        )

        # Attach typical child records that cascade on Employee deletion
        today = date(2026, 10, 28)
        AttendancePolicy.objects.update_or_create(
            company=self.company,
            defaults={
                "office_start_time": time(9, 30),
                "office_end_time": time(18, 30),
                "effective_from": today - timedelta(days=30),
            },
        )
        att = AttendanceRecord.objects.create(
            employee=self.emp,
            attendance_date=today,
            check_in=timezone.now(),
            status=AttendanceRecord.Status.PRESENT,
        )
        CompOffRecord.objects.create(
            employee=self.emp,
            attendance_record=att,
            worked_date=today - timedelta(days=3),
            credits_earned=Decimal("1.0"),
        )
        lt = LeaveType.objects.create(
            company=self.company,
            name="Casual Leave",
            code="CL",
            days_per_year=7,
        )
        LeaveApplication.objects.create(
            employee=self.emp,
            leave_type=lt,
            start_date=today + timedelta(days=1),
            end_date=today + timedelta(days=1),
            total_days=Decimal("1.0"),
            reason="Test leave",
        )
        role = Role.objects.create(role_key="salesperson", display_name="Salesperson")
        RoleAssignment.objects.create(employee=self.emp, role=role)

    def test_admin_delete_selected_preview_and_confirm(self):
        self.client.force_login(self.admin_user)

        # Step 1: Preview page ("Delete selected employees -> Go") must return 200
        preview_resp = self.client.post(
            "/admin/hrms/employee/",
            {
                "action": "delete_selected",
                "_selected_action": [str(self.emp.pk), str(self.emp2.pk)],
            },
        )
        self.assertEqual(preview_resp.status_code, 200)
        self.assertContains(preview_resp, "Myke Rollin")
        self.assertContains(preview_resp, "Joel")

        # Step 2: Confirm deletion ("Yes, I'm sure") must redirect 302 and remove both
        confirm_resp = self.client.post(
            "/admin/hrms/employee/",
            {
                "action": "delete_selected",
                "_selected_action": [str(self.emp.pk), str(self.emp2.pk)],
                "post": "yes",
            },
        )
        self.assertEqual(confirm_resp.status_code, 302)
        self.assertFalse(
            Employee.objects.filter(pk__in=[self.emp.pk, self.emp2.pk]).exists()
        )
        self.assertFalse(
            EmployeeLeaveBalance.objects.filter(
                e_name_id__in=[self.emp.pk, self.emp2.pk]
            ).exists()
        )
        self.assertFalse(
            EmployeeLeaveBalanceLive.objects.filter(
                e_name_id__in=[self.emp.pk, self.emp2.pk]
            ).exists()
        )
