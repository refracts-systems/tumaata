-- owners: sales
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: proof of delivery and customer returns as their own facts, and what an order is invoiced on (ADR-0200)

CREATE TYPE "sales"."invoice_basis" AS ENUM('delivery', 'proof');--> statement-breakpoint
CREATE TYPE "sales"."return_origin" AS ENUM('difference', 'customer');--> statement-breakpoint
CREATE TYPE "sales"."return_resolution" AS ENUM('credit', 'replace', 'none');--> statement-breakpoint
CREATE TYPE "sales"."return_status" AS ENUM('requested', 'accepted', 'closed', 'cancelled');--> statement-breakpoint
CREATE TABLE "sales"."customer_return_lines" (
	"tenant_id" uuid,
	"return_id" uuid,
	"delivery_id" uuid NOT NULL,
	"order_line_id" uuid,
	"quantity" bigint NOT NULL,
	"goods_back" boolean NOT NULL,
	"resolution" "sales"."return_resolution" NOT NULL,
	CONSTRAINT "customer_return_lines_pkey" PRIMARY KEY("tenant_id","return_id","order_line_id"),
	CONSTRAINT "customer_return_lines_quantity_check" CHECK ("quantity" > 0),
	CONSTRAINT "customer_return_lines_goods_check" CHECK ("resolution" <> 'none' or not "goods_back")
);
--> statement-breakpoint
CREATE TABLE "sales"."customer_return_receipt_lines" (
	"tenant_id" uuid,
	"receipt_id" uuid,
	"return_id" uuid NOT NULL,
	"order_line_id" uuid,
	"quantity" bigint NOT NULL,
	CONSTRAINT "customer_return_receipt_lines_pkey" PRIMARY KEY("tenant_id","receipt_id","order_line_id"),
	CONSTRAINT "customer_return_receipt_lines_quantity_check" CHECK ("quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "sales"."customer_return_receipts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"return_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"received_on" date NOT NULL,
	"received_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_return_receipts_tenant_id_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "sales"."customer_returns" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"delivery_id" uuid NOT NULL,
	"legal_entity_id" uuid NOT NULL,
	"number" text NOT NULL,
	"origin" "sales"."return_origin" NOT NULL,
	"status" "sales"."return_status" DEFAULT 'requested'::"sales"."return_status" NOT NULL,
	"requested_on" date NOT NULL,
	"reason" text NOT NULL,
	"requested_by" text NOT NULL,
	"accepted_by" text,
	"accepted_on" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_returns_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "customer_returns_tenant_delivery_id_key" UNIQUE("tenant_id","delivery_id","id"),
	CONSTRAINT "customer_returns_legal_entity_number_key" UNIQUE("tenant_id","legal_entity_id","number"),
	CONSTRAINT "customer_returns_accepted_check" CHECK (("status" in ('accepted', 'closed')) = ("accepted_on" is not null)
        and ("accepted_on" is null) = ("accepted_by" is null))
);
--> statement-breakpoint
CREATE TABLE "sales"."delivery_proof_lines" (
	"tenant_id" uuid,
	"proof_id" uuid,
	"delivery_id" uuid NOT NULL,
	"order_line_id" uuid,
	"delivered" bigint NOT NULL,
	"received" bigint NOT NULL,
	"reason" text,
	CONSTRAINT "delivery_proof_lines_pkey" PRIMARY KEY("tenant_id","proof_id","order_line_id"),
	CONSTRAINT "delivery_proof_lines_received_check" CHECK ("received" between 0 and "delivered"),
	CONSTRAINT "delivery_proof_lines_reason_check" CHECK (("received" < "delivered") = ("reason" is not null))
);
--> statement-breakpoint
CREATE TABLE "sales"."delivery_proofs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"tenant_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"delivery_id" uuid NOT NULL,
	"received_on" date NOT NULL,
	"received_by" text NOT NULL,
	"evidence" text,
	"note" text,
	"recorded_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_proofs_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "delivery_proofs_delivery_key" UNIQUE("tenant_id","delivery_id")
);
--> statement-breakpoint
ALTER TABLE "sales"."customers" ADD COLUMN "invoice_basis" "sales"."invoice_basis" DEFAULT 'delivery'::"sales"."invoice_basis" NOT NULL;--> statement-breakpoint
ALTER TABLE "sales"."orders" ADD COLUMN "invoice_basis" "sales"."invoice_basis" DEFAULT 'delivery'::"sales"."invoice_basis" NOT NULL;--> statement-breakpoint
CREATE INDEX "customer_return_receipt_lines_return_idx" ON "sales"."customer_return_receipt_lines" ("tenant_id","return_id");--> statement-breakpoint
CREATE INDEX "customer_return_receipts_return_idx" ON "sales"."customer_return_receipts" ("tenant_id","return_id");--> statement-breakpoint
CREATE INDEX "customer_returns_order_idx" ON "sales"."customer_returns" ("tenant_id","order_id");--> statement-breakpoint
CREATE INDEX "delivery_proofs_order_idx" ON "sales"."delivery_proofs" ("tenant_id","order_id");--> statement-breakpoint
ALTER TABLE "sales"."customer_return_lines" ADD CONSTRAINT "customer_return_lines_return_fkey" FOREIGN KEY ("tenant_id","delivery_id","return_id") REFERENCES "sales"."customer_returns"("tenant_id","delivery_id","id");--> statement-breakpoint
ALTER TABLE "sales"."customer_return_lines" ADD CONSTRAINT "customer_return_lines_delivery_line_fkey" FOREIGN KEY ("tenant_id","delivery_id","order_line_id") REFERENCES "sales"."delivery_lines"("tenant_id","delivery_id","order_line_id");--> statement-breakpoint
ALTER TABLE "sales"."customer_return_receipt_lines" ADD CONSTRAINT "customer_return_receipt_lines_receipt_fkey" FOREIGN KEY ("tenant_id","receipt_id") REFERENCES "sales"."customer_return_receipts"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "sales"."customer_return_receipt_lines" ADD CONSTRAINT "customer_return_receipt_lines_line_fkey" FOREIGN KEY ("tenant_id","return_id","order_line_id") REFERENCES "sales"."customer_return_lines"("tenant_id","return_id","order_line_id");--> statement-breakpoint
ALTER TABLE "sales"."customer_return_receipts" ADD CONSTRAINT "customer_return_receipts_return_fkey" FOREIGN KEY ("tenant_id","return_id") REFERENCES "sales"."customer_returns"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "sales"."customer_returns" ADD CONSTRAINT "customer_returns_delivery_fkey" FOREIGN KEY ("tenant_id","order_id","delivery_id") REFERENCES "sales"."deliveries"("tenant_id","order_id","id");--> statement-breakpoint
ALTER TABLE "sales"."delivery_proof_lines" ADD CONSTRAINT "delivery_proof_lines_proof_fkey" FOREIGN KEY ("tenant_id","proof_id") REFERENCES "sales"."delivery_proofs"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "sales"."delivery_proof_lines" ADD CONSTRAINT "delivery_proof_lines_delivery_line_fkey" FOREIGN KEY ("tenant_id","delivery_id","order_line_id") REFERENCES "sales"."delivery_lines"("tenant_id","delivery_id","order_line_id");--> statement-breakpoint
ALTER TABLE "sales"."delivery_proofs" ADD CONSTRAINT "delivery_proofs_delivery_fkey" FOREIGN KEY ("tenant_id","order_id","delivery_id") REFERENCES "sales"."deliveries"("tenant_id","order_id","id");--> statement-breakpoint
CREATE OR REPLACE FUNCTION sales.keep_delivery_outcome()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, sales
AS $$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = '23514',
    CONSTRAINT = 'delivery_outcome_immutable',
    MESSAGE = 'a proof of delivery and a receipt of returned goods are never edited or deleted';
END
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION sales.keep_customer_return()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, sales
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF to_jsonb(NEW) - ARRAY['status', 'accepted_by', 'accepted_on', 'updated_at']
        = to_jsonb(OLD) - ARRAY['status', 'accepted_by', 'accepted_on', 'updated_at']
      AND ((OLD.status = 'requested' AND NEW.status IN ('accepted', 'cancelled'))
        OR (OLD.status = 'accepted' AND NEW.status = 'closed'
          AND NEW.accepted_by = OLD.accepted_by AND NEW.accepted_on = OLD.accepted_on)) THEN
      RETURN NEW;
    END IF;
  END IF;

  RAISE EXCEPTION USING
    ERRCODE = '23514',
    CONSTRAINT = 'customer_returns_immutable',
    MESSAGE = 'a return only moves on, and what it says is never edited or deleted';
END
$$;--> statement-breakpoint
CREATE TRIGGER sales_delivery_proofs_immutable_trigger
BEFORE UPDATE OR DELETE ON sales.delivery_proofs
FOR EACH ROW EXECUTE FUNCTION sales.keep_delivery_outcome();--> statement-breakpoint
CREATE TRIGGER sales_delivery_proofs_no_truncate_trigger
BEFORE TRUNCATE ON sales.delivery_proofs
FOR EACH STATEMENT EXECUTE FUNCTION sales.keep_delivery_outcome();--> statement-breakpoint
CREATE TRIGGER sales_delivery_proof_lines_immutable_trigger
BEFORE UPDATE OR DELETE ON sales.delivery_proof_lines
FOR EACH ROW EXECUTE FUNCTION sales.keep_delivery_outcome();--> statement-breakpoint
CREATE TRIGGER sales_delivery_proof_lines_no_truncate_trigger
BEFORE TRUNCATE ON sales.delivery_proof_lines
FOR EACH STATEMENT EXECUTE FUNCTION sales.keep_delivery_outcome();--> statement-breakpoint
CREATE TRIGGER sales_customer_return_lines_immutable_trigger
BEFORE UPDATE OR DELETE ON sales.customer_return_lines
FOR EACH ROW EXECUTE FUNCTION sales.keep_delivery_outcome();--> statement-breakpoint
CREATE TRIGGER sales_customer_return_lines_no_truncate_trigger
BEFORE TRUNCATE ON sales.customer_return_lines
FOR EACH STATEMENT EXECUTE FUNCTION sales.keep_delivery_outcome();--> statement-breakpoint
CREATE TRIGGER sales_customer_return_receipts_immutable_trigger
BEFORE UPDATE OR DELETE ON sales.customer_return_receipts
FOR EACH ROW EXECUTE FUNCTION sales.keep_delivery_outcome();--> statement-breakpoint
CREATE TRIGGER sales_customer_return_receipts_no_truncate_trigger
BEFORE TRUNCATE ON sales.customer_return_receipts
FOR EACH STATEMENT EXECUTE FUNCTION sales.keep_delivery_outcome();--> statement-breakpoint
CREATE TRIGGER sales_customer_return_receipt_lines_immutable_trigger
BEFORE UPDATE OR DELETE ON sales.customer_return_receipt_lines
FOR EACH ROW EXECUTE FUNCTION sales.keep_delivery_outcome();--> statement-breakpoint
CREATE TRIGGER sales_customer_return_receipt_lines_no_truncate_trigger
BEFORE TRUNCATE ON sales.customer_return_receipt_lines
FOR EACH STATEMENT EXECUTE FUNCTION sales.keep_delivery_outcome();--> statement-breakpoint
CREATE TRIGGER sales_customer_returns_immutable_trigger
BEFORE UPDATE OR DELETE ON sales.customer_returns
FOR EACH ROW EXECUTE FUNCTION sales.keep_customer_return();--> statement-breakpoint
CREATE TRIGGER sales_customer_returns_no_truncate_trigger
BEFORE TRUNCATE ON sales.customer_returns
FOR EACH STATEMENT EXECUTE FUNCTION sales.keep_customer_return();
