CREATE SCHEMA "hive";
--> statement-breakpoint
CREATE TABLE "hive"."burn_transactions" (
	"signature" text PRIMARY KEY NOT NULL,
	"cycle_id" bigint NOT NULL,
	"mint" text NOT NULL,
	"is_main_token" boolean NOT NULL,
	"amount" numeric(40, 0) NOT NULL,
	"slot" bigint NOT NULL,
	"block_time" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hive"."buyback_transactions" (
	"signature" text PRIMARY KEY NOT NULL,
	"cycle_id" bigint NOT NULL,
	"mint" text NOT NULL,
	"is_main_token" boolean NOT NULL,
	"spent_asset" text NOT NULL,
	"spent_amount" numeric(40, 0) NOT NULL,
	"tokens_bought" numeric(40, 0) NOT NULL,
	"venue" text NOT NULL,
	"slot" bigint NOT NULL,
	"block_time" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hive"."protocol_config_history" (
	"version" integer PRIMARY KEY NOT NULL,
	"config" jsonb NOT NULL,
	"proposed_signature" text,
	"applied_signature" text NOT NULL,
	"applied_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hive"."cycles" (
	"id" bigint PRIMARY KEY NOT NULL,
	"state" text NOT NULL,
	"cycle_account" text,
	"snapshot_hash" text,
	"budget_lamports" numeric(40, 0),
	"spent_lamports" numeric(40, 0) DEFAULT '0' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finalized_at" timestamp with time zone,
	"commit_signature" text,
	"finalize_signature" text,
	"failure" text
);
--> statement-breakpoint
CREATE TABLE "hive"."eligibility_records" (
	"cycle_id" bigint NOT NULL,
	"mint" text NOT NULL,
	"eligible" boolean NOT NULL,
	"reason" text,
	"real_buyers" integer NOT NULL,
	"volume" numeric(40, 0) NOT NULL,
	"score" numeric(40, 0) NOT NULL,
	"rank" integer,
	"selected" boolean DEFAULT false NOT NULL,
	CONSTRAINT "eligibility_records_cycle_id_mint_pk" PRIMARY KEY("cycle_id","mint")
);
--> statement-breakpoint
CREATE TABLE "hive"."indexer_checkpoints" (
	"stream" text PRIMARY KEY NOT NULL,
	"last_signature" text,
	"last_slot" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hive"."keeper_executions" (
	"cycle_id" bigint NOT NULL,
	"step" text NOT NULL,
	"status" text NOT NULL,
	"signature" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" text,
	"payload" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "keeper_executions_cycle_id_step_pk" PRIMARY KEY("cycle_id","step")
);
--> statement-breakpoint
CREATE TABLE "hive"."launch_attempts" (
	"mint" text PRIMARY KEY NOT NULL,
	"creator" text NOT NULL,
	"metadata_uri" text NOT NULL,
	"status" text DEFAULT 'prepared' NOT NULL,
	"signature" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hive"."markets" (
	"mint" text PRIMARY KEY NOT NULL,
	"venue" text DEFAULT 'curve' NOT NULL,
	"pool" text,
	"complete" boolean DEFAULT false NOT NULL,
	"migrated_signature" text,
	"virtual_token_reserves" numeric(40, 0),
	"virtual_quote_reserves" numeric(40, 0),
	"real_token_reserves" numeric(40, 0),
	"real_quote_reserves" numeric(40, 0),
	"bonding_progress_bps" integer,
	"updated_slot" bigint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hive"."price_snapshots" (
	"mint" text NOT NULL,
	"bucket" timestamp with time zone NOT NULL,
	"open" numeric(40, 0) NOT NULL,
	"high" numeric(40, 0) NOT NULL,
	"low" numeric(40, 0) NOT NULL,
	"close" numeric(40, 0) NOT NULL,
	"volume_quote" numeric(40, 0) NOT NULL,
	CONSTRAINT "price_snapshots_mint_bucket_pk" PRIMARY KEY("mint","bucket")
);
--> statement-breakpoint
CREATE TABLE "hive"."ranking_snapshots" (
	"cycle_id" bigint PRIMARY KEY NOT NULL,
	"strategy" text NOT NULL,
	"hash" text NOT NULL,
	"canonical_json" text NOT NULL,
	"config" jsonb NOT NULL,
	"result" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hive"."token_metadata" (
	"mint" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"symbol" text NOT NULL,
	"uri" text NOT NULL,
	"image" text,
	"description" text,
	"website" text,
	"x" text,
	"telegram" text,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hive"."tokens" (
	"mint" text PRIMARY KEY NOT NULL,
	"quote_mint" text NOT NULL,
	"depth" integer NOT NULL,
	"mayhem" boolean DEFAULT false NOT NULL,
	"creator" text NOT NULL,
	"bonding_curve" text NOT NULL,
	"token_program" text NOT NULL,
	"decimals" integer NOT NULL,
	"created_signature" text NOT NULL,
	"created_slot" bigint NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"launched_via_hive" boolean DEFAULT false NOT NULL,
	"pairing_verified_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "hive"."trades" (
	"signature" text NOT NULL,
	"ix_index" integer NOT NULL,
	"mint" text NOT NULL,
	"wallet" text NOT NULL,
	"is_buy" boolean NOT NULL,
	"token_amount" numeric(40, 0) NOT NULL,
	"quote_amount" numeric(40, 0) NOT NULL,
	"slot" bigint NOT NULL,
	"block_time" timestamp with time zone NOT NULL,
	CONSTRAINT "trades_signature_ix_index_pk" PRIMARY KEY("signature","ix_index")
);
--> statement-breakpoint
CREATE TABLE "hive"."treasury_transactions" (
	"signature" text NOT NULL,
	"ix_index" integer DEFAULT 0 NOT NULL,
	"kind" text NOT NULL,
	"asset" text NOT NULL,
	"amount" numeric(40, 0) DEFAULT '0' NOT NULL,
	"cycle_id" bigint,
	"detail" jsonb,
	"slot" bigint NOT NULL,
	"block_time" timestamp with time zone NOT NULL,
	"confirmation" text DEFAULT 'confirmed' NOT NULL,
	CONSTRAINT "treasury_transactions_signature_ix_index_pk" PRIMARY KEY("signature","ix_index")
);
--> statement-breakpoint
ALTER TABLE "hive"."burn_transactions" ADD CONSTRAINT "burn_transactions_cycle_id_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "hive"."cycles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hive"."buyback_transactions" ADD CONSTRAINT "buyback_transactions_cycle_id_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "hive"."cycles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hive"."eligibility_records" ADD CONSTRAINT "eligibility_records_cycle_id_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "hive"."cycles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hive"."markets" ADD CONSTRAINT "markets_mint_tokens_mint_fk" FOREIGN KEY ("mint") REFERENCES "hive"."tokens"("mint") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hive"."price_snapshots" ADD CONSTRAINT "price_snapshots_mint_tokens_mint_fk" FOREIGN KEY ("mint") REFERENCES "hive"."tokens"("mint") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hive"."ranking_snapshots" ADD CONSTRAINT "ranking_snapshots_cycle_id_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "hive"."cycles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hive"."token_metadata" ADD CONSTRAINT "token_metadata_mint_tokens_mint_fk" FOREIGN KEY ("mint") REFERENCES "hive"."tokens"("mint") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hive"."trades" ADD CONSTRAINT "trades_mint_tokens_mint_fk" FOREIGN KEY ("mint") REFERENCES "hive"."tokens"("mint") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "burns_mint" ON "hive"."burn_transactions" USING btree ("mint");--> statement-breakpoint
CREATE INDEX "burns_cycle" ON "hive"."burn_transactions" USING btree ("cycle_id");--> statement-breakpoint
CREATE INDEX "buybacks_mint" ON "hive"."buyback_transactions" USING btree ("mint");--> statement-breakpoint
CREATE INDEX "buybacks_cycle" ON "hive"."buyback_transactions" USING btree ("cycle_id");--> statement-breakpoint
CREATE INDEX "eligibility_mint" ON "hive"."eligibility_records" USING btree ("mint");--> statement-breakpoint
CREATE UNIQUE INDEX "tokens_created_sig" ON "hive"."tokens" USING btree ("created_signature");--> statement-breakpoint
CREATE INDEX "tokens_quote" ON "hive"."tokens" USING btree ("quote_mint");--> statement-breakpoint
CREATE INDEX "trades_mint_slot" ON "hive"."trades" USING btree ("mint","slot");--> statement-breakpoint
CREATE INDEX "treasury_kind_time" ON "hive"."treasury_transactions" USING btree ("kind","block_time");