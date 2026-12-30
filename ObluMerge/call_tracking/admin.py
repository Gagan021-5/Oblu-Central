from django.contrib import admin
from django.db.models import Q

from .models import CallLog, CallTrackingProfile


class HasRecordingFilter(admin.SimpleListFilter):
    title = "recording status"
    parameter_name = "has_recording"

    def lookups(self, request, model_admin):
        return (
            ("yes", "Has recording (Any)"),
            ("dialer", "OEM dialer recording"),
            ("fallback", "Mic fallback (call_*.m4a)"),
            ("no", "No recording"),
        )

    def queryset(self, request, queryset):
        val = self.value()
        has_audio = Q(audio_file__isnull=False) & ~Q(audio_file="")
        if val == "yes":
            return queryset.filter(has_audio)
        if val == "no":
            return queryset.filter(Q(audio_file__isnull=True) | Q(audio_file=""))
        if val == "fallback":
            return queryset.filter(has_audio, recording_filename__regex=r"^call_[0-9]+\.m4a$")
        if val == "dialer":
            return queryset.filter(has_audio).exclude(recording_filename__regex=r"^call_[0-9]+\.m4a$")
        return queryset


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
        "source",
        "call_type",
        "duration",
        "timestamp",
        "recording_filename",
        "storage_key",
        "synced_at",
    )

    list_filter = (
        "source",
        "call_type",
        HasRecordingFilter,
        "timestamp",
    )

    search_fields = (
        "user__username",
        "user__first_name",
        "user__last_name",
        "user__email",
        "phone_number",
        "recording_filename",
        "audio_file",
    )

    list_select_related = ("user",)
    ordering = ("-timestamp",)
    readonly_fields = ("synced_at", "storage_key")

    @admin.display(description="S3 / Storage Key", ordering="audio_file")
    def storage_key(self, obj):
        return obj.audio_file.name if obj.audio_file else "-"
