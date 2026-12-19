import re
from django.conf import settings
from django.db import models
from call_tracking.models import normalize_phone


class BusinessCallLog(models.Model):
    """
    Isolated WhatsApp Business call log entry (metadata only, no audio recordings).
    Stored separately from call_tracking.CallLog so SIM call tracking stays untouched.
    """

    CALL_TYPE_CHOICES = [
        ("incoming", "Incoming"),
        ("outgoing", "Outgoing"),
        ("missed", "Missed"),
    ]

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="business_call_logs",
    )
    phone_number = models.CharField(
        max_length=100,
        db_index=True,
        help_text="Phone number or WhatsApp contact name captured from notification.",
    )
    normalized_phone = models.CharField(
        max_length=100,
        blank=True,
        default="",
        db_index=True,
        help_text="E.164 normalized phone number when numeric.",
    )
    contact_label = models.CharField(
        max_length=150,
        blank=True,
        default="",
        help_text="Saved contact display name from WhatsApp notification.",
    )
    call_type = models.CharField(
        max_length=10,
        choices=CALL_TYPE_CHOICES,
        db_index=True,
    )
    duration = models.PositiveIntegerField(
        default=0,
        help_text="Call duration in seconds.",
    )
    timestamp = models.DateTimeField(
        db_index=True,
        help_text="When the WhatsApp call occurred on the device.",
    )
    synced_at = models.DateTimeField(
        auto_now_add=True,
        help_text="When this record was synced to the server.",
    )
    customer = models.ForeignKey(
        "customer_dashboard.Customer",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="business_call_logs",
        help_text="Matched customer based on phone number or contact label.",
    )

    class Meta:
        db_table = "business_call_logs"
        ordering = ["-timestamp"]
        constraints = [
            models.UniqueConstraint(
                fields=["user", "phone_number", "timestamp"],
                name="unique_business_call_log_entry",
            ),
        ]

    def save(self, *args, **kwargs):
        if self.phone_number and not self.normalized_phone:
            digits = re.sub(r"\D", "", self.phone_number)
            if len(digits) >= 7:
                self.normalized_phone = normalize_phone(self.phone_number)
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.user.username} - {self.contact_label or self.phone_number} ({self.call_type}, {self.duration}s)"
