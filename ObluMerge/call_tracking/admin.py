from django.contrib import admin

from .models import CallLog, CallTrackingProfile


@admin.register(CallTrackingProfile)
class CallTrackingProfileAdmin(admin.ModelAdmin):
    list_display = ("id", "user", "consent_given")
    list_filter = ("consent_given",)
    search_fields = ("user__username", "user__email")
    def get_queryset(self, request):
        return super().get_queryset(request).select_related("user").filter(user__is_active=True)


@admin.register(CallLog)
class CallLogAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "user",
        "phone_number",
        "call_type",
        "duration",
        "timestamp",
        "synced_at",
    )

    list_filter = (
        "call_type",
        "timestamp",
    )

    search_fields = (
        "user__username",
        "user__email",
        "phone_number",
    )

    ordering = ("-timestamp",)
    readonly_fields = ("synced_at",)

admin.site.register(CallTrackingProfile)