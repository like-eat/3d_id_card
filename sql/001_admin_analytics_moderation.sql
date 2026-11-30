-- ============================================================================
-- 3D 微缩数字名片 · 迁移脚本 001
-- 模块：/admin 管理员后台 + 个人名片中心 + 访客统计 + 内容风控
-- 兼容：PostgreSQL 15+ / WorkBuddy Cloud / Supabase RLS 体系
-- 说明：本脚本幂等，可在云端 SQL 控制台安全重复执行。
-- ============================================================================

-- 1. 扩展既有主表 cards：新增风控审核状态、举报数、浏览量冗余字段
ALTER TABLE cards
  ADD COLUMN IF NOT EXISTS moderation_status TEXT NOT NULL DEFAULT 'clean'
    CHECK (moderation_status IN ('clean', 'flagged', 'taken_down')),
  ADD COLUMN IF NOT EXISTS moderation_reason TEXT,
  ADD COLUMN IF NOT EXISTS moderated_by UUID,
  ADD COLUMN IF NOT EXISTS moderated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS report_count INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS view_count INT NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_cards_moderation ON cards (moderation_status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_cards_owner ON cards (owner_id, updated_at DESC);

-- 2. 新增 user_profiles：用户台账、RBAC 角色（user/admin）与账号封禁状态
CREATE TABLE IF NOT EXISTS user_profiles (
  user_id      UUID PRIMARY KEY,
  email        TEXT,
  display_name TEXT,
  role         TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'banned')),
  ban_reason   TEXT,
  banned_at    TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_profiles_role_status ON user_profiles (role, status);
CREATE INDEX IF NOT EXISTS idx_user_profiles_last_seen ON user_profiles (last_seen_at DESC);

-- 3. 新增 card_events：公开页访客行为埋点（PV / UV / 微信复制 / 外链点击 / 彩蛋 / 做同款）
CREATE TABLE IF NOT EXISTS card_events (
  id           BIGSERIAL PRIMARY KEY,
  card_id      BIGINT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  slug         TEXT NOT NULL,
  event_type   TEXT NOT NULL CHECK (
    event_type IN ('page_view', 'copy_wechat', 'link_click', 'easter_egg', 'poster_download', 'remake_click')
  ),
  target       TEXT,
  visitor_hash TEXT NOT NULL,
  referrer     TEXT,
  device_type  TEXT NOT NULL DEFAULT 'desktop' CHECK (device_type IN ('mobile', 'desktop')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_card_events_card_time ON card_events (card_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_card_events_time_type ON card_events (created_at DESC, event_type);

-- 4. 新增 card_reports：公开页违规举报工单表
CREATE TABLE IF NOT EXISTS card_reports (
  id            BIGSERIAL PRIMARY KEY,
  card_id       BIGINT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  slug          TEXT NOT NULL,
  reason        TEXT NOT NULL CHECK (reason IN ('spam', 'adult', 'fraud', 'harassment', 'illegal', 'other')),
  detail        TEXT,
  reporter_hash TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'resolved_takedown', 'dismissed')),
  handled_by    UUID,
  handle_note   TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  handled_at    TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_card_reports_status_time ON card_reports (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_card_reports_card ON card_reports (card_id, created_at DESC);

-- 5. 新增 blocked_keywords：管理员可热配置的敏感词库与黑名单域名
CREATE TABLE IF NOT EXISTS blocked_keywords (
  id         BIGSERIAL PRIMARY KEY,
  keyword    TEXT NOT NULL UNIQUE,
  category   TEXT NOT NULL DEFAULT 'word' CHECK (category IN ('word', 'domain')),
  severity   TEXT NOT NULL DEFAULT 'block' CHECK (severity IN ('block', 'flag')),
  enabled    BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_blocked_keywords_enabled ON blocked_keywords (enabled, category);

-- 6. 新增 admin_audit_logs：不可篡改的管理员审计日志表
CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id          BIGSERIAL PRIMARY KEY,
  admin_id    UUID NOT NULL,
  admin_email TEXT,
  action      TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id   TEXT NOT NULL,
  reason      TEXT,
  metadata    JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_time ON admin_audit_logs (created_at DESC);

-- ============================================================================
-- 7. 权限辅助函数（SECURITY DEFINER，避免 RLS 递归）
-- ============================================================================

CREATE OR REPLACE FUNCTION is_admin()
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM user_profiles
    WHERE user_id = auth.uid()
      AND role = 'admin'
      AND status = 'active'
  );
$$;

CREATE OR REPLACE FUNCTION is_user_not_banned(p_uid UUID)
RETURNS BOOLEAN
LANGUAGE SQL
SECURITY DEFINER
STABLE
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM user_profiles
    WHERE user_id = p_uid
      AND status = 'banned'
  );
$$;

-- 防止普通用户直接篡改 cards 表上的风控状态与统计计数字段
CREATE OR REPLACE FUNCTION guard_cards_moderation_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  IF NOT is_admin() AND current_setting('app.bypass_mod_guard', true) IS DISTINCT FROM '1' THEN
    IF NEW.moderation_status IS DISTINCT FROM OLD.moderation_status
       OR NEW.moderation_reason IS DISTINCT FROM OLD.moderation_reason
       OR NEW.moderated_by IS DISTINCT FROM OLD.moderated_by
       OR NEW.moderated_at IS DISTINCT FROM OLD.moderated_at
       OR NEW.report_count IS DISTINCT FROM OLD.report_count
       OR NEW.view_count IS DISTINCT FROM OLD.view_count THEN
      RAISE EXCEPTION 'forbidden: moderation and analytics fields are read-only for regular users';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_cards_moderation ON cards;
CREATE TRIGGER trg_guard_cards_moderation
  BEFORE UPDATE ON cards
  FOR EACH ROW
  EXECUTE FUNCTION guard_cards_moderation_columns();

-- ============================================================================
-- 8. 行级安全策略（RLS）
-- ============================================================================

ALTER TABLE user_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE card_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE card_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE blocked_keywords ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_audit_logs ENABLE ROW LEVEL SECURITY;

-- user_profiles：本人可读，管理员可读全部；写操作统一走 RPC（禁止客户端自提权）
DROP POLICY IF EXISTS "user_profiles_read_own_or_admin" ON user_profiles;
CREATE POLICY "user_profiles_read_own_or_admin"
  ON user_profiles FOR SELECT
  USING (user_id = auth.uid() OR is_admin());

-- cards：补充管理员全量可读 + 公开页强过滤已下架或封禁作者
DROP POLICY IF EXISTS "cards_admin_select_all" ON cards;
CREATE POLICY "cards_admin_select_all"
  ON cards FOR SELECT
  USING (is_admin());

DROP POLICY IF EXISTS "cards_public_published_clean" ON cards;
CREATE POLICY "cards_public_published_clean"
  ON cards FOR SELECT
  USING (
    status = 'published'
    AND moderation_status <> 'taken_down'
    AND is_user_not_banned(owner_id)
  );

-- card_events：名片主人仅可读自己名片的事件；管理员可读全量；写入统一走 record_card_event RPC
DROP POLICY IF EXISTS "card_events_read_owner_or_admin" ON card_events;
CREATE POLICY "card_events_read_owner_or_admin"
  ON card_events FOR SELECT
  USING (
    is_admin()
    OR EXISTS (SELECT 1 FROM cards c WHERE c.id = card_events.card_id AND c.owner_id = auth.uid())
  );

-- card_reports：仅管理员可读；匿名/用户提交统一走 submit_card_report RPC
DROP POLICY IF EXISTS "card_reports_admin_select" ON card_reports;
CREATE POLICY "card_reports_admin_select"
  ON card_reports FOR SELECT
  USING (is_admin());

-- blocked_keywords：仅管理员可读写（普通用户发布前通过 check_content_moderation RPC 校验，不暴露完整词库）
DROP POLICY IF EXISTS "blocked_keywords_admin_all" ON blocked_keywords;
CREATE POLICY "blocked_keywords_admin_all"
  ON blocked_keywords FOR ALL
  USING (is_admin())
  WITH CHECK (is_admin());

-- admin_audit_logs：仅管理员只读（由管理 RPC 自动写入，禁止修改删除）
DROP POLICY IF EXISTS "admin_audit_logs_admin_select" ON admin_audit_logs;
CREATE POLICY "admin_audit_logs_admin_select"
  ON admin_audit_logs FOR SELECT
  USING (is_admin());

-- ============================================================================
-- 9. 9 个核心服务端 RPC（SECURITY DEFINER）
-- ============================================================================

-- RPC 1: 同步当前登录用户台账并返回角色/状态
CREATE OR REPLACE FUNCTION sync_my_profile(
  p_email TEXT DEFAULT NULL,
  p_display_name TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_row user_profiles%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'unauthenticated';
  END IF;

  INSERT INTO user_profiles (user_id, email, display_name, last_seen_at)
  VALUES (v_uid, NULLIF(TRIM(p_email), ''), NULLIF(TRIM(p_display_name), ''), NOW())
  ON CONFLICT (user_id) DO UPDATE SET
    email = COALESCE(NULLIF(TRIM(EXCLUDED.email), ''), user_profiles.email),
    display_name = COALESCE(NULLIF(TRIM(EXCLUDED.display_name), ''), user_profiles.display_name),
    last_seen_at = NOW()
  RETURNING * INTO v_row;

  RETURN to_jsonb(v_row);
END;
$$;

-- RPC 2: 公开名片页匿名上报访客事件（PV / 微信复制 / 外链点击 / 彩蛋 / 海报 / 做同款）
CREATE OR REPLACE FUNCTION record_card_event(
  p_slug TEXT,
  p_event_type TEXT,
  p_target TEXT DEFAULT NULL,
  p_visitor_hash TEXT DEFAULT 'anon',
  p_referrer TEXT DEFAULT NULL,
  p_device_type TEXT DEFAULT 'desktop'
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_card_id BIGINT;
BEGIN
  SELECT id INTO v_card_id
  FROM cards
  WHERE slug = p_slug
    AND status = 'published'
    AND moderation_status <> 'taken_down'
    AND is_user_not_banned(owner_id)
  LIMIT 1;

  IF v_card_id IS NULL THEN
    RETURN FALSE;
  END IF;

  INSERT INTO card_events (card_id, slug, event_type, target, visitor_hash, referrer, device_type)
  VALUES (
    v_card_id,
    p_slug,
    p_event_type,
    LEFT(COALESCE(p_target, ''), 120),
    LEFT(COALESCE(p_visitor_hash, 'anon'), 64),
    LEFT(COALESCE(p_referrer, 'direct'), 120),
    CASE WHEN p_device_type = 'mobile' THEN 'mobile' ELSE 'desktop' END
  );

  IF p_event_type = 'page_view' THEN
    PERFORM set_config('app.bypass_mod_guard', '1', true);
    UPDATE cards SET view_count = view_count + 1 WHERE id = v_card_id;
  END IF;

  RETURN TRUE;
END;
$$;

-- RPC 3: 公开页提交违规举报（24h 内同访客同卡防重 + 累计 >= 3 次自动标红 flagged）
CREATE OR REPLACE FUNCTION submit_card_report(
  p_slug TEXT,
  p_reason TEXT,
  p_detail TEXT DEFAULT NULL,
  p_reporter_hash TEXT DEFAULT 'anon'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_card_id BIGINT;
  v_dup INT;
  v_pending_cnt INT;
BEGIN
  SELECT id INTO v_card_id
  FROM cards
  WHERE slug = p_slug AND status = 'published'
  LIMIT 1;

  IF v_card_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'message', '名片不存在或尚未公开');
  END IF;

  SELECT COUNT(*) INTO v_dup
  FROM card_reports
  WHERE card_id = v_card_id
    AND reporter_hash = LEFT(COALESCE(p_reporter_hash, 'anon'), 64)
    AND created_at > NOW() - INTERVAL '24 hours';

  IF v_dup > 0 THEN
    RETURN jsonb_build_object('ok', false, 'message', '你已提交过举报，管理员正在核实中');
  END IF;

  INSERT INTO card_reports (card_id, slug, reason, detail, reporter_hash)
  VALUES (
    v_card_id,
    p_slug,
    p_reason,
    LEFT(COALESCE(p_detail, ''), 300),
    LEFT(COALESCE(p_reporter_hash, 'anon'), 64)
  );

  SELECT COUNT(*) INTO v_pending_cnt
  FROM card_reports
  WHERE card_id = v_card_id AND status = 'pending';

  PERFORM set_config('app.bypass_mod_guard', '1', true);
  UPDATE cards
  SET
    report_count = report_count + 1,
    moderation_status = CASE
      WHEN moderation_status = 'clean' AND v_pending_cnt >= 3 THEN 'flagged'
      ELSE moderation_status
    END
  WHERE id = v_card_id;

  RETURN jsonb_build_object('ok', true, 'message', '举报已收到，感谢共建安全社区');
END;
$$;

-- RPC 4: 发布前服务端敏感词与黑名单域名扫描
CREATE OR REPLACE FUNCTION check_content_moderation(
  p_texts TEXT[],
  p_urls TEXT[] DEFAULT ARRAY[]::TEXT[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_joined_text TEXT := LOWER(COALESCE(array_to_string(p_texts, ' '), ''));
  v_joined_urls TEXT := LOWER(COALESCE(array_to_string(p_urls, ' '), ''));
  v_hit_block TEXT;
  v_hit_flag TEXT;
BEGIN
  -- 检查账号是否被封禁
  IF auth.uid() IS NOT NULL AND NOT is_user_not_banned(auth.uid()) THEN
    RETURN jsonb_build_object(
      'passed', false,
      'action', 'block',
      'reason', '当前账号已被管理员限制发布，请联系管理员核实'
    );
  END IF;

  -- 先查直接拦截级（block）
  SELECT keyword INTO v_hit_block
  FROM blocked_keywords
  WHERE enabled = TRUE
    AND severity = 'block'
    AND (
      (category = 'word' AND POSITION(LOWER(keyword) IN v_joined_text) > 0)
      OR (category = 'domain' AND POSITION(LOWER(keyword) IN v_joined_urls) > 0)
    )
  LIMIT 1;

  IF v_hit_block IS NOT NULL THEN
    RETURN jsonb_build_object(
      'passed', false,
      'action', 'block',
      'reason', '内容包含违规词或受限域名，请修改后再发布'
    );
  END IF;

  -- 再查疑似标红级（flag）
  SELECT keyword INTO v_hit_flag
  FROM blocked_keywords
  WHERE enabled = TRUE
    AND severity = 'flag'
    AND (
      (category = 'word' AND POSITION(LOWER(keyword) IN v_joined_text) > 0)
      OR (category = 'domain' AND POSITION(LOWER(keyword) IN v_joined_urls) > 0)
    )
  LIMIT 1;

  IF v_hit_flag IS NOT NULL THEN
    RETURN jsonb_build_object(
      'passed', true,
      'action', 'flag',
      'reason', '内容命中人工复核规则，已放行并进入审核队列'
    );
  END IF;

  RETURN jsonb_build_object('passed', true, 'action', 'clean', 'reason', NULL);
END;
$$;

-- RPC 5: 个人名片中心访客统计（p_card_id 为 NULL 时统计名下全部名片）
CREATE OR REPLACE FUNCTION get_card_stats(
  p_card_id BIGINT DEFAULT NULL,
  p_days INT DEFAULT 7
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_days INT := GREATEST(1, LEAST(COALESCE(p_days, 7), 90));
  v_since TIMESTAMPTZ := DATE_TRUNC('day', NOW()) - ((v_days - 1) || ' days')::INTERVAL;
  v_summary JSONB;
  v_daily JSONB;
  v_targets JSONB;
  v_devices JSONB;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'unauthenticated';
  END IF;

  WITH scoped AS (
    SELECT e.*
    FROM card_events e
    JOIN cards c ON c.id = e.card_id
    WHERE (c.owner_id = v_uid OR is_admin())
      AND (p_card_id IS NULL OR e.card_id = p_card_id)
      AND e.created_at >= v_since
  )
  SELECT jsonb_build_object(
    'pv', COUNT(*) FILTER (WHERE event_type = 'page_view'),
    'uv', COUNT(DISTINCT visitor_hash) FILTER (WHERE event_type = 'page_view'),
    'copy_wechat', COUNT(*) FILTER (WHERE event_type = 'copy_wechat'),
    'link_click', COUNT(*) FILTER (WHERE event_type = 'link_click'),
    'easter_egg', COUNT(*) FILTER (WHERE event_type = 'easter_egg'),
    'poster_download', COUNT(*) FILTER (WHERE event_type = 'poster_download'),
    'remake_click', COUNT(*) FILTER (WHERE event_type = 'remake_click')
  ) INTO v_summary FROM scoped;

  WITH days AS (
    SELECT generate_series(DATE_TRUNC('day', v_since), DATE_TRUNC('day', NOW()), INTERVAL '1 day')::DATE AS d
  ),
  scoped AS (
    SELECT DATE_TRUNC('day', e.created_at)::DATE AS d, e.event_type, e.visitor_hash
    FROM card_events e
    JOIN cards c ON c.id = e.card_id
    WHERE (c.owner_id = v_uid OR is_admin())
      AND (p_card_id IS NULL OR e.card_id = p_card_id)
      AND e.created_at >= v_since
  )
  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'date', TO_CHAR(days.d, 'MM-DD'),
      'pv', COALESCE((SELECT COUNT(*) FROM scoped s WHERE s.d = days.d AND s.event_type = 'page_view'), 0),
      'uv', COALESCE((SELECT COUNT(DISTINCT s.visitor_hash) FROM scoped s WHERE s.d = days.d AND s.event_type = 'page_view'), 0),
      'interactions', COALESCE((SELECT COUNT(*) FROM scoped s WHERE s.d = days.d AND s.event_type <> 'page_view'), 0)
    ) ORDER BY days.d
  ), '[]'::JSONB) INTO v_daily FROM days;

  WITH scoped AS (
    SELECT COALESCE(NULLIF(target, ''), event_type) AS label, COUNT(*) AS cnt
    FROM card_events e
    JOIN cards c ON c.id = e.card_id
    WHERE (c.owner_id = v_uid OR is_admin())
      AND (p_card_id IS NULL OR e.card_id = p_card_id)
      AND e.created_at >= v_since
      AND e.event_type IN ('copy_wechat', 'link_click', 'easter_egg')
    GROUP BY 1
    ORDER BY cnt DESC
    LIMIT 6
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('label', label, 'count', cnt)), '[]'::JSONB)
  INTO v_targets FROM scoped;

  WITH scoped AS (
    SELECT e.device_type
    FROM card_events e
    JOIN cards c ON c.id = e.card_id
    WHERE (c.owner_id = v_uid OR is_admin())
      AND (p_card_id IS NULL OR e.card_id = p_card_id)
      AND e.created_at >= v_since
      AND e.event_type = 'page_view'
  )
  SELECT jsonb_build_object(
    'mobile', COUNT(*) FILTER (WHERE device_type = 'mobile'),
    'desktop', COUNT(*) FILTER (WHERE device_type = 'desktop')
  ) INTO v_devices FROM scoped;

  RETURN jsonb_build_object(
    'summary', COALESCE(v_summary, '{}'::JSONB),
    'daily', v_daily,
    'top_targets', v_targets,
    'devices', COALESCE(v_devices, jsonb_build_object('mobile', 0, 'desktop', 0))
  );
END;
$$;

-- RPC 6: 管理员全站运营总览大盘
CREATE OR REPLACE FUNCTION get_admin_overview(p_days INT DEFAULT 14)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_days INT := GREATEST(1, LEAST(COALESCE(p_days, 14), 90));
  v_since TIMESTAMPTZ := DATE_TRUNC('day', NOW()) - ((v_days - 1) || ' days')::INTERVAL;
  v_kpi JSONB;
  v_daily JSONB;
  v_templates JSONB;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'forbidden: admin only';
  END IF;

  SELECT jsonb_build_object(
    'total_users', (SELECT COUNT(*) FROM user_profiles),
    'banned_users', (SELECT COUNT(*) FROM user_profiles WHERE status = 'banned'),
    'total_cards', (SELECT COUNT(*) FROM cards),
    'published_cards', (SELECT COUNT(*) FROM cards WHERE status = 'published' AND moderation_status <> 'taken_down'),
    'flagged_cards', (SELECT COUNT(*) FROM cards WHERE moderation_status = 'flagged'),
    'taken_down_cards', (SELECT COUNT(*) FROM cards WHERE moderation_status = 'taken_down'),
    'pending_reports', (SELECT COUNT(*) FROM card_reports WHERE status = 'pending'),
    'period_pv', (SELECT COUNT(*) FROM card_events WHERE event_type = 'page_view' AND created_at >= v_since),
    'period_uv', (SELECT COUNT(DISTINCT visitor_hash) FROM card_events WHERE event_type = 'page_view' AND created_at >= v_since)
  ) INTO v_kpi;

  WITH days AS (
    SELECT generate_series(DATE_TRUNC('day', v_since), DATE_TRUNC('day', NOW()), INTERVAL '1 day')::DATE AS d
  )
  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'date', TO_CHAR(days.d, 'MM-DD'),
      'pv', COALESCE((SELECT COUNT(*) FROM card_events e WHERE DATE_TRUNC('day', e.created_at)::DATE = days.d AND e.event_type = 'page_view'), 0),
      'uv', COALESCE((SELECT COUNT(DISTINCT e.visitor_hash) FROM card_events e WHERE DATE_TRUNC('day', e.created_at)::DATE = days.d AND e.event_type = 'page_view'), 0),
      'new_cards', COALESCE((SELECT COUNT(*) FROM cards c WHERE DATE_TRUNC('day', c.created_at)::DATE = days.d), 0)
    ) ORDER BY days.d
  ), '[]'::JSONB) INTO v_daily FROM days;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('template', tpl, 'count', cnt) ORDER BY cnt DESC), '[]'::JSONB)
  INTO v_templates
  FROM (
    SELECT COALESCE(scene_spec->>'template', 'unknown') AS tpl, COUNT(*) AS cnt
    FROM cards
    GROUP BY 1
  ) t;

  RETURN jsonb_build_object('kpi', v_kpi, 'daily', v_daily, 'templates', v_templates);
END;
$$;

-- RPC 7: 管理员审核 / 一键下架 / 恢复名片（自动记录审计日志）
CREATE OR REPLACE FUNCTION admin_moderate_card(
  p_card_id BIGINT,
  p_action TEXT,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_admin_email TEXT;
  v_next_mod TEXT;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'forbidden: admin only';
  END IF;

  IF p_action = 'takedown' THEN v_next_mod := 'taken_down';
  ELSIF p_action IN ('restore', 'approve') THEN v_next_mod := 'clean';
  ELSIF p_action = 'flag' THEN v_next_mod := 'flagged';
  ELSE RAISE EXCEPTION 'invalid action: %', p_action;
  END IF;

  SELECT email INTO v_admin_email FROM user_profiles WHERE user_id = v_admin_id;

  PERFORM set_config('app.bypass_mod_guard', '1', true);
  UPDATE cards
  SET
    moderation_status = v_next_mod,
    moderation_reason = CASE WHEN v_next_mod = 'clean' THEN NULL ELSE NULLIF(TRIM(p_reason), '') END,
    moderated_by = v_admin_id,
    moderated_at = NOW()
  WHERE id = p_card_id;

  INSERT INTO admin_audit_logs (admin_id, admin_email, action, target_type, target_id, reason)
  VALUES (v_admin_id, v_admin_email, p_action || '_card', 'card', p_card_id::TEXT, p_reason);

  RETURN jsonb_build_object('ok', true, 'moderation_status', v_next_mod);
END;
$$;

-- RPC 8: 管理员封禁 / 解封用户账号（自动记录审计日志）
CREATE OR REPLACE FUNCTION admin_set_user_status(
  p_user_id UUID,
  p_status TEXT,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_admin_email TEXT;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'forbidden: admin only';
  END IF;
  IF p_status NOT IN ('active', 'banned') THEN
    RAISE EXCEPTION 'invalid status';
  END IF;
  IF p_user_id = v_admin_id AND p_status = 'banned' THEN
    RAISE EXCEPTION 'cannot ban yourself';
  END IF;

  SELECT email INTO v_admin_email FROM user_profiles WHERE user_id = v_admin_id;

  UPDATE user_profiles
  SET
    status = p_status,
    ban_reason = CASE WHEN p_status = 'banned' THEN NULLIF(TRIM(p_reason), '') ELSE NULL END,
    banned_at = CASE WHEN p_status = 'banned' THEN NOW() ELSE NULL END
  WHERE user_id = p_user_id;

  INSERT INTO admin_audit_logs (admin_id, admin_email, action, target_type, target_id, reason)
  VALUES (
    v_admin_id,
    v_admin_email,
    CASE WHEN p_status = 'banned' THEN 'ban_user' ELSE 'unban_user' END,
    'user',
    p_user_id::TEXT,
    p_reason
  );

  RETURN jsonb_build_object('ok', true, 'status', p_status);
END;
$$;

-- RPC 9: 管理员处置举报工单（可选联动一键下架名片）
CREATE OR REPLACE FUNCTION admin_handle_report(
  p_report_id BIGINT,
  p_decision TEXT,
  p_note TEXT DEFAULT NULL,
  p_takedown_card BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_admin_email TEXT;
  v_card_id BIGINT;
BEGIN
  IF NOT is_admin() THEN
    RAISE EXCEPTION 'forbidden: admin only';
  END IF;
  IF p_decision NOT IN ('resolved_takedown', 'dismissed') THEN
    RAISE EXCEPTION 'invalid decision';
  END IF;

  SELECT card_id INTO v_card_id FROM card_reports WHERE id = p_report_id;
  IF v_card_id IS NULL THEN
    RAISE EXCEPTION 'report not found';
  END IF;

  SELECT email INTO v_admin_email FROM user_profiles WHERE user_id = v_admin_id;

  UPDATE card_reports
  SET status = p_decision, handled_by = v_admin_id, handle_note = p_note, handled_at = NOW()
  WHERE id = p_report_id;

  IF p_takedown_card OR p_decision = 'resolved_takedown' THEN
    PERFORM admin_moderate_card(v_card_id, 'takedown', COALESCE(NULLIF(TRIM(p_note), ''), '因违规举报经核实下架'));
  END IF;

  INSERT INTO admin_audit_logs (admin_id, admin_email, action, target_type, target_id, reason, metadata)
  VALUES (
    v_admin_id,
    v_admin_email,
    'handle_report',
    'report',
    p_report_id::TEXT,
    p_note,
    jsonb_build_object('decision', p_decision, 'card_id', v_card_id, 'takedown', p_takedown_card)
  );

  RETURN jsonb_build_object('ok', true);
END;
$$;

-- ============================================================================
-- 10. 初始默认敏感词种子（管理员可在 /admin 后台随时增删启停）
-- ============================================================================

INSERT INTO blocked_keywords (keyword, category, severity) VALUES
  ('兼职刷单', 'word', 'block'),
  ('网络赌博', 'word', 'block'),
  ('办假证', 'word', 'block'),
  ('高利贷', 'word', 'flag'),
  ('代开发票', 'word', 'flag'),
  ('bit.ly/spam-demo', 'domain', 'block')
ON CONFLICT (keyword) DO NOTHING;

-- ============================================================================
-- 授权首位管理员（将下方邮箱替换为你的登录邮箱后执行一次即可）：
-- UPDATE user_profiles SET role = 'admin' WHERE email = 'your-email@example.com';
-- ============================================================================
