from django.contrib import admin
from .models import BusinessCallLog


@admin.register(BusinessCallLog)
class BusinessCallLogAdmin(admin.ModelAdmin):
    list_display = ("id", "user", "phone_number", "contact_label", "call_type", "duration", "timestamp")
    list_filter = ("call_type", "timestamp")
    search_fields = ("phone_number", "contact_label", "user__username")
