from django.urls import path
from .views import (
    BusinessCallListView,
    BusinessCallStatsView,
    BusinessCallSyncView,
    BusinessCallUserListView,
)

urlpatterns = [
    path("sync/", BusinessCallSyncView.as_view(), name="business-calls-sync"),
    path("users/", BusinessCallUserListView.as_view(), name="business-calls-users"),
    path("stats/", BusinessCallStatsView.as_view(), name="business-calls-stats"),
    path("stats/<int:user_id>/", BusinessCallStatsView.as_view(), name="business-calls-user-stats"),
    path("", BusinessCallListView.as_view(), name="business-calls-list"),
]
