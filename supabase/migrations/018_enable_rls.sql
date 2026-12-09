-- ============================================================================
-- 018_enable_rls.sql
-- 目的：消除 Supabase「Table publicly accessible」警告（public schema 未啟用 RLS）。
-- 做法：
--   1) public schema 全部資料表 ENABLE ROW LEVEL SECURITY
--   2) 以 RESTRICTIVE 政策對 anon / authenticated 全面拒絕 SELECT/INSERT/UPDATE/DELETE
--   3) 後端一律使用 service_role（BYPASSRLS），功能不受影響；前端不直連 Supabase
-- 影響範圍：僅 public schema；Storage 既有政策不動。
-- 冪等：可重複執行（ALTER 可重入、policy 先 DROP 再 CREATE）。
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1) 已知 20 張表：逐表啟用 RLS（明確列出，方便核對）
--    admin_notification_reads / admin_notifications / bulletin_posts
--    campaign_event_photos / campaign_events / campaign_platforms
--    event_rsvps / garbage_routes / garbage_special_dates / garbage_stops
--    line_friends / page_views / rich_menu_contents
--    safety_care_logs / safety_checkins / safety_members / safety_notification_logs
--    user_feedback / user_feedback_photos / user_feedback_status_logs
-- ---------------------------------------------------------------------------
ALTER TABLE IF EXISTS public.admin_notification_reads   ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.admin_notifications        ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.bulletin_posts             ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.campaign_event_photos      ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.campaign_events            ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.campaign_platforms         ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.event_rsvps                ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.garbage_routes             ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.garbage_special_dates      ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.garbage_stops              ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.line_friends               ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.page_views                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.rich_menu_contents         ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.safety_care_logs           ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.safety_checkins            ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.safety_members             ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.safety_notification_logs   ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.user_feedback              ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.user_feedback_photos       ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.user_feedback_status_logs  ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- 2) 保險：public schema 若有清單外的資料表（含未來新增），一併啟用 RLS
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT c.relname AS tbl
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p')          -- 一般表 / 分割表
      AND c.relrowsecurity = false
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', r.tbl);
    RAISE NOTICE 'RLS enabled on public.%', r.tbl;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 3) 拒絕政策：anon / authenticated 對所有 public 表「全命令」拒絕
--    使用 RESTRICTIVE：即使未來有人誤加 permissive 政策，仍以拒絕為準
--    （service_role 具 BYPASSRLS，不受此政策限制）
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT c.relname AS tbl
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p')
  LOOP
    EXECUTE format(
      'DROP POLICY IF EXISTS deny_all_anon_authenticated ON public.%I',
      r.tbl
    );
    EXECUTE format(
      'CREATE POLICY deny_all_anon_authenticated ON public.%I '
      'AS RESTRICTIVE FOR ALL TO anon, authenticated '
      'USING (false) WITH CHECK (false)',
      r.tbl
    );
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 4) 驗證：確認每張表都已啟用 RLS（執行後請看這張結果表，全部應為 true）
-- ---------------------------------------------------------------------------
SELECT
  c.relname                                    AS table_name,
  c.relrowsecurity                             AS rls_enabled,
  (SELECT count(*) FROM pg_policies p
    WHERE p.schemaname = 'public'
      AND p.tablename = c.relname)             AS policy_count
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relkind IN ('r', 'p')
ORDER BY c.relname;
