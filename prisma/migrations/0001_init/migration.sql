-- CreateTable
CREATE TABLE "accounts_user" (
    "id" SERIAL NOT NULL,
    "email" TEXT NOT NULL,
    "password" TEXT NOT NULL,
    "first_name" TEXT NOT NULL DEFAULT '',
    "last_name" TEXT NOT NULL DEFAULT '',
    "organization" TEXT NOT NULL DEFAULT '',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "is_staff" BOOLEAN NOT NULL DEFAULT false,
    "is_superuser" BOOLEAN NOT NULL DEFAULT false,
    "last_login" TIMESTAMP(3),
    "date_joined" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "accounts_user_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "apikeys_apikey" (
    "id" SERIAL NOT NULL,
    "owner_id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "hashed_key" TEXT NOT NULL,
    "scopes" JSONB NOT NULL DEFAULT '[]',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3),

    CONSTRAINT "apikeys_apikey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gateway_service" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "base_url" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "timeout_seconds" INTEGER NOT NULL DEFAULT 30,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gateway_service_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gateway_route" (
    "id" SERIAL NOT NULL,
    "service_id" INTEGER NOT NULL,
    "path_prefix" TEXT NOT NULL,
    "methods" JSONB NOT NULL DEFAULT '[]',
    "strip_prefix" BOOLEAN NOT NULL DEFAULT true,
    "auth_required" BOOLEAN NOT NULL DEFAULT true,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gateway_route_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ratelimit_ratelimitpolicy" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "algorithm" TEXT NOT NULL DEFAULT 'token_bucket',
    "limit" INTEGER NOT NULL,
    "window_seconds" INTEGER NOT NULL,
    "burst" INTEGER,
    "route_id" INTEGER,
    "consumer_id" INTEGER,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ratelimit_ratelimitpolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "analytics_requestlog" (
    "id" SERIAL NOT NULL,
    "consumer_id" INTEGER,
    "api_key_id" INTEGER,
    "route_id" INTEGER,
    "method" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "status_code" INTEGER NOT NULL,
    "latency_ms" INTEGER NOT NULL DEFAULT 0,
    "ip" TEXT,
    "user_agent" TEXT NOT NULL DEFAULT '',
    "response_bytes" INTEGER NOT NULL DEFAULT 0,
    "rate_limited" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "analytics_requestlog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "analytics_requeststat" (
    "id" SERIAL NOT NULL,
    "bucket" TIMESTAMP(3) NOT NULL,
    "route_id" INTEGER,
    "total" INTEGER NOT NULL DEFAULT 0,
    "error_count" INTEGER NOT NULL DEFAULT 0,
    "rate_limited_count" INTEGER NOT NULL DEFAULT 0,
    "avg_latency_ms" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "p95_latency_ms" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "analytics_requeststat_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "abuse_abuserule" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "rule_type" TEXT NOT NULL,
    "threshold" INTEGER NOT NULL,
    "window_minutes" INTEGER NOT NULL DEFAULT 5,
    "block_minutes" INTEGER NOT NULL DEFAULT 15,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "abuse_abuserule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "abuse_blockentry" (
    "id" SERIAL NOT NULL,
    "subject_type" TEXT NOT NULL,
    "subject_value" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "rule_id" INTEGER,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3),

    CONSTRAINT "abuse_blockentry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "accounts_user_email_key" ON "accounts_user"("email");

-- CreateIndex
CREATE UNIQUE INDEX "apikeys_apikey_hashed_key_key" ON "apikeys_apikey"("hashed_key");

-- CreateIndex
CREATE INDEX "apikeys_apikey_prefix_idx" ON "apikeys_apikey"("prefix");

-- CreateIndex
CREATE INDEX "apikeys_apikey_hashed_key_idx" ON "apikeys_apikey"("hashed_key");

-- CreateIndex
CREATE UNIQUE INDEX "gateway_service_slug_key" ON "gateway_service"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "gateway_route_path_prefix_key" ON "gateway_route"("path_prefix");

-- CreateIndex
CREATE INDEX "analytics_requestlog_created_at_idx" ON "analytics_requestlog"("created_at");

-- CreateIndex
CREATE INDEX "analytics_requestlog_consumer_id_created_at_idx" ON "analytics_requestlog"("consumer_id", "created_at");

-- CreateIndex
CREATE INDEX "analytics_requestlog_route_id_created_at_idx" ON "analytics_requestlog"("route_id", "created_at");

-- CreateIndex
CREATE INDEX "analytics_requestlog_status_code_idx" ON "analytics_requestlog"("status_code");

-- CreateIndex
CREATE INDEX "analytics_requeststat_bucket_idx" ON "analytics_requeststat"("bucket");

-- CreateIndex
CREATE INDEX "abuse_blockentry_subject_type_subject_value_is_active_idx" ON "abuse_blockentry"("subject_type", "subject_value", "is_active");

-- AddForeignKey
ALTER TABLE "apikeys_apikey" ADD CONSTRAINT "apikeys_apikey_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "accounts_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gateway_route" ADD CONSTRAINT "gateway_route_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "gateway_service"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ratelimit_ratelimitpolicy" ADD CONSTRAINT "ratelimit_ratelimitpolicy_route_id_fkey" FOREIGN KEY ("route_id") REFERENCES "gateway_route"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ratelimit_ratelimitpolicy" ADD CONSTRAINT "ratelimit_ratelimitpolicy_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "accounts_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analytics_requestlog" ADD CONSTRAINT "analytics_requestlog_consumer_id_fkey" FOREIGN KEY ("consumer_id") REFERENCES "accounts_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analytics_requestlog" ADD CONSTRAINT "analytics_requestlog_api_key_id_fkey" FOREIGN KEY ("api_key_id") REFERENCES "apikeys_apikey"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analytics_requestlog" ADD CONSTRAINT "analytics_requestlog_route_id_fkey" FOREIGN KEY ("route_id") REFERENCES "gateway_route"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analytics_requeststat" ADD CONSTRAINT "analytics_requeststat_route_id_fkey" FOREIGN KEY ("route_id") REFERENCES "gateway_route"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "abuse_blockentry" ADD CONSTRAINT "abuse_blockentry_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "abuse_abuserule"("id") ON DELETE SET NULL ON UPDATE CASCADE;

