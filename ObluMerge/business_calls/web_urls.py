from django.urls import path
from .views import business_calls_dashboard_view

urlpatterns = [
    path("", business_calls_dashboard_view, name="business_calls_dashboard"),
]
