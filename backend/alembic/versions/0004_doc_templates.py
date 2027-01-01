"""Work sheet / quotation template fields and the business logo.

Revision ID: 0004
Revises: 0003
"""

import sqlalchemy as sa

from alembic import op

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("client_documents", sa.Column("venue", sa.String(300), nullable=True))
    op.add_column("client_document_lines", sa.Column("line_date", sa.Date(), nullable=True))
    op.add_column("client_document_lines", sa.Column("bill_no", sa.String(60), nullable=True))
    op.add_column("client_document_lines", sa.Column("venue", sa.String(300), nullable=True))
    op.add_column("client_document_lines", sa.Column("details", sa.String(300), nullable=True))
    op.add_column(
        "client_document_lines",
        sa.Column("days", sa.Numeric(8, 2), nullable=False, server_default="1"),
    )
    op.create_check_constraint("days_positive", "client_document_lines", "days > 0")
    op.add_column("organizations", sa.Column("logo_data_url", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("organizations", "logo_data_url")
    op.drop_constraint("days_positive", "client_document_lines", type_="check")
    for col in ("days", "details", "venue", "bill_no", "line_date"):
        op.drop_column("client_document_lines", col)
    op.drop_column("client_documents", "venue")
