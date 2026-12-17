from django.urls import path
from .views import call_tracking_dashboard_view

urlpatterns = [
    path("", call_tracking_dashboard_view, name="call_tracking_dashboard"),
]
