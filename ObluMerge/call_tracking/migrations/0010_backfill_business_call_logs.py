from django.db import migrations


def backfill_business_call_logs(apps, schema_editor):
    connection = schema_editor.connection
    existing_tables = connection.introspection.table_names()
    if "business_call_logs" not in existing_tables or "call_logs" not in existing_tables:
        return

    with connection.cursor() as cursor:
        if connection.vendor == "postgresql":
            cursor.execute(
                """
                INSERT INTO call_logs (
                    user_id,
                    phone_number,
                    normalized_phone,
                    source,
                    contact_label,
                    call_type,
                    duration,
                    timestamp,
                    synced_at,
                    customer_id,
                    recording_filename,
                    note
                )
                SELECT
                    b.user_id,
                    b.phone_number,
                    COALESCE(b.normalized_phone, ''),
                    'whatsapp_business',
                    COALESCE(b.contact_label, ''),
                    b.call_type,
                    b.duration,
                    b.timestamp,
                    b.synced_at,
                    b.customer_id,
                    '',
                    ''
                FROM business_call_logs b
                ON CONFLICT (user_id, phone_number, timestamp) DO NOTHING
                """
            )
        else:
            cursor.execute(
                """
                INSERT INTO call_logs (
                    user_id,
                    phone_number,
                    normalized_phone,
                    source,
                    contact_label,
                    call_type,
                    duration,
                    timestamp,
                    synced_at,
                    customer_id,
                    recording_filename,
                    note
                )
                SELECT
                    b.user_id,
                    b.phone_number,
                    COALESCE(b.normalized_phone, ''),
                    'whatsapp_business',
                    COALESCE(b.contact_label, ''),
                    b.call_type,
                    b.duration,
                    b.timestamp,
                    b.synced_at,
                    b.customer_id,
                    '',
                    ''
                FROM business_call_logs b
                WHERE NOT EXISTS (
                    SELECT 1 FROM call_logs c
                    WHERE c.user_id = b.user_id
                      AND c.phone_number = b.phone_number
                      AND c.timestamp = b.timestamp
                )
                """
            )


class Migration(migrations.Migration):

    dependencies = [
        ("call_tracking", "0009_alter_calllog_call_type"),
    ]

    operations = [
        migrations.RunPython(backfill_business_call_logs, migrations.RunPython.noop),
    ]
