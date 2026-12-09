require('dotenv').config({ quiet: true });

const path = require('path');
const express = require('express');
const line = require('@line/bot-sdk');
const { createClient } = require('@supabase/supabase-js');

const app = express();
const isRunningOnVercel = Boolean(process.env.VERCEL);

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const LIFF_ID = process.env.LIFF_ID || '';
const LIFF_FORM_URL = process.env.LIFF_FORM_URL || `http://localhost:${PORT}/liff.html`;
const CANDIDATE_NAME = process.env.CANDIDATE_NAME || 'ＯＯ';
const FEEDBACK_CATEGORIES = new Set(['環境', '治安', '銀髮', '親子', '其他']);

const lineConfig = {
  channelAccessToken: process.env.LINE_CHANNEL_ACCESS_TOKEN || '',
  channelSecret: process.env.LINE_CHANNEL_SECRET || '',
};

const hasLineCredentials =
  Boolean(lineConfig.channelAccessToken) &&
  Boolean(lineConfig.channelSecret) &&
  !lineConfig.channelAccessToken.includes('your_line_') &&
  !lineConfig.channelSecret.includes('your_line_');

const supabaseUrl = process.env.SUPABASE_URL || '';
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || '';
const hasSupabaseCredentials =
  /^https?:\/\//.test(supabaseUrl) && !supabaseAnonKey.includes('your_supabase_');

// anon 客戶端僅保留作為環境設定檢查（runtimeConfig.hasSupabaseCredentials）；
// public schema 已啟用 RLS 並對 anon/authenticated 全面拒絕，後端資料存取一律走 supabaseAdmin。
const supabase = hasSupabaseCredentials
  ? createClient(supabaseUrl, supabaseAnonKey)
  : null;

const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const hasSupabaseServiceRole =
  /^https?:\/\//.test(supabaseUrl) &&
  Boolean(supabaseServiceRoleKey) &&
  !supabaseServiceRoleKey.includes('your_supabase_');

const supabaseAdmin = hasSupabaseServiceRole
  ? createClient(supabaseUrl, supabaseServiceRoleKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    })
  : null;

const lineLoginChannelId = process.env.LINE_LOGIN_CHANNEL_ID || '';
const hasLineLoginChannelId =
  Boolean(lineLoginChannelId) && !lineLoginChannelId.includes('your_line_');

// 許願池後台管理員白名單（逗號分隔 LINE user id，即 LINE verify API 回傳的 sub）
const adminLineUserIds = new Set(
  String(process.env.ADMIN_LINE_USER_IDS || '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
);
const hasAdminWhitelist = adminLineUserIds.size > 0;

function isAdminLineUserId(lineUserId) {
  if (!lineUserId) return false;
  return adminLineUserIds.has(lineUserId);
}

const STORAGE_BUCKET_WISH_PHOTOS = 'wish-photos';
const STORAGE_BUCKET_PLATFORM_COVERS = 'platform-covers';
const STORAGE_BUCKET_EVENT_COVERS = 'event-covers';
const SIGNED_UPLOAD_URL_EXPIRES_IN = 60 * 10;
const SIGNED_READ_URL_EXPIRES_IN = 60 * 30;
const EVENT_ALBUM_MAX_PHOTOS = 6;
const EVENT_NOTIFY_RECIPIENT_HARD_LIMIT = 500;
const LINE_ID_TOKEN_VERIFY_URL = 'https://api.line.me/oauth2/v2.1/verify';

const lineClient = hasLineCredentials
  ? new line.messagingApi.MessagingApiClient({
      channelAccessToken: lineConfig.channelAccessToken,
    })
  : null;

app.post('/webhook', line.middleware(lineConfig), async (req, res) => {
  try {
    const results = await Promise.all(req.body.events.map(handleEvent));
    res.json(results);
  } catch (error) {
    console.error('Webhook handling failed:', error);
    res.status(500).end();
  }
});

app.use(express.json({ limit: '1mb' }));

// Vercel serves /public from its CDN. Keep express.static only for local dev.
if (!isRunningOnVercel) {
  app.use(express.static(PUBLIC_DIR));
}

app.get('/', (req, res) => {
  res.redirect('/liff.html');
});

const ADMIN_LIFF_ID = process.env.ADMIN_LIFF_ID || '';

app.get('/api/client-config', (req, res) => {
  res.json({
    liffId: LIFF_ID,
    liffFormUrl: LIFF_FORM_URL,
    candidateName: CANDIDATE_NAME,
    adminLiffId: ADMIN_LIFF_ID,
  });
});

app.get('/api/config', (req, res) => {
  res.json({
    liffId: LIFF_ID,
    candidateName: CANDIDATE_NAME,
  });
});

app.get('/api/platforms', async (req, res) => {
  if (!supabaseAdmin) {
    return res.status(500).json({
      success: false,
      message: 'Supabase 尚未完成設定，請先檢查環境變數。',
    });
  }

  try {
    const { data, error } = await supabaseAdmin
      .from('campaign_platforms')
      .select('id, sort_order, subtitle, title, description, icon, theme_color, agree_count, summary, cover_image_path, is_featured, is_published')
      .eq('is_published', true)
      .order('sort_order', { ascending: true });

    if (error) {
      console.error('Fetch campaign_platforms failed:', error);
      return res.status(500).json({
        success: false,
        message: '服務資料讀取失敗，請稍後再試。',
      });
    }

    // 為有封面的服務產生 signed read URL
    const withCovers = await Promise.all((data || []).map(async (p) => {
      const coverUrl = await getPlatformCoverSignedUrl(p.cover_image_path);
      const { cover_image_path, ...rest } = p;
      return { ...rest, cover_url: coverUrl };
    }));

    return res.json({
      success: true,
      data: withCovers,
    });
  } catch (error) {
    console.error('Platforms API failed:', error);
    return res.status(500).json({
      success: false,
      message: '伺服器忙碌中，請稍後再試。',
    });
  }
});

// 里民端單筆服務詳情（含 content 全文）
app.get('/api/platforms/:id', async (req, res) => {
  if (!supabaseAdmin) {
    return res.status(500).json({
      success: false,
      message: 'Supabase 尚未完成設定，請先檢查環境變數。',
    });
  }

  const platformId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(platformId) || platformId <= 0) {
    return res.status(400).json({
      success: false,
      message: '服務編號不正確。',
    });
  }

  try {
    const { data, error } = await supabaseAdmin
      .from('campaign_platforms')
      .select('id, sort_order, subtitle, title, description, icon, theme_color, agree_count, summary, content, cover_image_path, is_featured, is_published')
      .eq('id', platformId)
      .eq('is_published', true)
      .single();

    if (error) {
      if (error.code === 'PGRST116') {
        return res.status(404).json({
          success: false,
          message: '找不到這筆服務或尚未上架。',
        });
      }
      console.error('Fetch platform detail failed:', error);
      return res.status(500).json({
        success: false,
        message: '服務資料讀取失敗，請稍後再試。',
      });
    }

    const coverUrl = await getPlatformCoverSignedUrl(data.cover_image_path);
    const { cover_image_path, ...rest } = data;

    return res.json({
      success: true,
      data: { ...rest, cover_url: coverUrl },
    });
  } catch (error) {
    console.error('Platform detail API failed:', error);
    return res.status(500).json({
      success: false,
      message: '伺服器忙碌中，請稍後再試。',
    });
  }
});

app.post('/api/platforms/:id/agree', async (req, res) => {
  if (!supabaseAdmin) {
    return res.status(500).json({
      success: false,
      message: 'Supabase 尚未完成設定，請先檢查環境變數。',
    });
  }

  const platformId = Number.parseInt(req.params.id, 10);

  if (!Number.isInteger(platformId) || platformId <= 0) {
    return res.status(400).json({
      success: false,
      message: '服務編號不正確。',
    });
  }

  try {
    const result = await incrementPlatformAgreeCount(platformId);

    return res.json({
      success: true,
      message: '感謝您的支持，我們已收到這份認同。',
      data: result,
    });
  } catch (error) {
    const statusCode = error.code === 'NOT_FOUND' ? 404 : 500;

    if (statusCode === 500) {
      console.error('Platform agree API failed:', error);
    }

    return res.status(statusCode).json({
      success: false,
      message:
        error.code === 'NOT_FOUND'
          ? '找不到指定的服務資料。'
          : '支持票數更新失敗，請稍後再試。',
    });
  }
});

// ============================================================================
// 活動報名 API（里民端）
//   - 列表：upcoming 第一筆為主打，列表不重複；upcoming/past 只看 start_at
//   - 詳情：含封面、相簿（最多 6 張 signed URL）、video_url、rsvp_count、my_rsvp
//   - RSVP：報名 INSERT / 取消 DELETE；未上架不可報名；已結束不可「新」報名，
//           但已報名者結束後仍可取消（不擋取消）
//   - 未上架活動對非管理員回 404
// ============================================================================

// 撈取並組成活動列表：{ next, upcoming[], past[] }
app.get('/api/events', async (req, res) => {
  if (!supabaseAdmin) {
    return res.status(500).json({
      success: false,
      message: 'Supabase Service Role 尚未完成設定。',
    });
  }

  try {
    const nowIso = new Date().toISOString();

    // scope=upcoming：第一屏（下一場＋即將到來）；scope=past：過往足跡背景補載；
    // 不帶 scope：一次回全部（相容舊契約）
    const scope = req.query.scope === 'upcoming' || req.query.scope === 'past' ? req.query.scope : null;

    let listQuery = supabaseAdmin
      .from('campaign_events')
      .select(
        'id, title, description, start_at, end_at, location, cover_image_path, rsvp_count, is_published'
      )
      .eq('is_published', true);
    if (scope === 'upcoming') {
      listQuery = listQuery.gte('start_at', nowIso).order('start_at', { ascending: true });
    } else if (scope === 'past') {
      listQuery = listQuery.lt('start_at', nowIso).order('start_at', { ascending: false });
    } else {
      listQuery = listQuery.order('start_at', { ascending: true });
    }

    const { data, error } = await listQuery;

    if (error) {
      console.error('events list fetch failed:', error);
      return res.status(500).json({
        success: false,
        message: '活動列表讀取失敗，請稍後再試。',
      });
    }

    const all = data || [];
    let upcomingRaw;
    let pastRaw;
    if (scope === 'upcoming') {
      upcomingRaw = all;
      pastRaw = [];
    } else if (scope === 'past') {
      // 查詢已 start_at desc
      upcomingRaw = [];
      pastRaw = all;
    } else {
      upcomingRaw = all.filter((e) => new Date(e.start_at) >= new Date(nowIso));
      pastRaw = all.filter((e) => new Date(e.start_at) < new Date(nowIso));
    }

    // upcoming 第一筆為主打，列表不重複
    const nextItem = upcomingRaw.length > 0 ? upcomingRaw[0] : null;
    const upcomingRest = upcomingRaw.slice(1);

    // past 由近到遠（start_at desc）
    const pastSorted = pastRaw.slice().sort((a, b) => new Date(b.start_at) - new Date(a.start_at));

    // 列表封面一律簽縮圖 URL（image transform；詳情 API 才簽原圖大圖）
    const decorate = async (e) => {
      const coverUrl = await getEventCoverSignedUrl(e.cover_image_path, EVENT_LIST_COVER_TRANSFORM);
      const { cover_image_path, is_published, ...rest } = e;
      return { ...rest, cover_url: coverUrl };
    };

    const [nextDecorated, upcomingDecor, pastDecor] = await Promise.all([
      nextItem ? decorate(nextItem) : Promise.resolve(null),
      Promise.all(upcomingRest.map(decorate)),
      Promise.all(pastSorted.map(decorate)),
    ]);

    return res.json({
      success: true,
      data: {
        next: nextDecorated,
        upcoming: upcomingDecor,
        past: pastDecor,
      },
    });
  } catch (error) {
    console.error('events list failed:', error);
    return res.status(500).json({
      success: false,
      message: '伺服器忙碌中，請稍後再試。',
    });
  }
});

// 活動詳情（含相簿 signed URL、my_rsvp、rsvp_count）
app.get('/api/events/:id', async (req, res) => {
  let identity;
  try {
    identity = await authenticateLineIdentity(req);
  } catch (error) {
    return handleAuthOrServerError(res, error, 'event detail auth failed');
  }

  if (!supabaseAdmin) {
    return res.status(500).json({
      success: false,
      message: 'Supabase Service Role 尚未完成設定。',
    });
  }

  const eventId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(eventId) || eventId <= 0) {
    return res.status(400).json({
      success: false,
      message: '活動編號不正確。',
    });
  }

  try {
    const { data: eventRow, error: fetchError } = await supabaseAdmin
      .from('campaign_events')
      .select(
        'id, title, description, content, start_at, end_at, location, cover_image_path, video_url, rsvp_count, is_published'
      )
      .eq('id', eventId)
      .single();

    if (fetchError || !eventRow) {
      const code = fetchError && fetchError.code;
      if (code === 'PGRST116') {
        return res.status(404).json({
          success: false,
          message: '找不到這筆活動或尚未上架。',
        });
      }
      console.error('event detail fetch failed:', fetchError);
      return res.status(500).json({
        success: false,
        message: '活動內容讀取失敗，請稍後再試。',
      });
    }

    // 未上架活動對非管理員回 404
    if (!eventRow.is_published && !isAdminLineUserId(identity.lineUserId)) {
      return res.status(404).json({
        success: false,
        message: '找不到這筆活動或尚未上架。',
      });
    }

    const [coverUrl, albumResult, myRsvpResult] = await Promise.all([
      getEventCoverSignedUrl(eventRow.cover_image_path),
      supabaseAdmin
        .from('campaign_event_photos')
        .select('id, storage_path, sort_order')
        .eq('event_id', eventId)
        .order('sort_order', { ascending: true })
        .order('id', { ascending: true }),
      supabaseAdmin
        .from('event_rsvps')
        .select('id')
        .eq('event_id', eventId)
        .eq('line_user_id', identity.lineUserId)
        .maybeSingle(),
    ]);

    if (albumResult.error) {
      console.error('event album fetch failed:', albumResult.error);
    }
    if (myRsvpResult.error) {
      console.error('my rsvp check failed:', myRsvpResult.error);
    }

    const albumPhotos = [];
    for (const photo of (albumResult.data || [])) {
      let signedUrl = null;
      if (photo.storage_path) {
        try {
          const { data, error } = await supabaseAdmin.storage
            .from(STORAGE_BUCKET_EVENT_COVERS)
            .createSignedUrl(photo.storage_path, SIGNED_READ_URL_EXPIRES_IN);
          if (!error && data) {
            signedUrl = data.signedUrl;
          }
        } catch (err) {
          console.error('event album signed URL error:', err.message);
        }
      }
      albumPhotos.push({
        id: photo.id,
        sort_order: photo.sort_order,
        signed_url: signedUrl,
      });
    }

    const { cover_image_path, is_published, ...rest } = eventRow;

    return res.json({
      success: true,
      data: {
        ...rest,
        cover_url: coverUrl,
        album: albumPhotos,
        rsvp_count: Number(eventRow.rsvp_count) || 0,
        my_rsvp: Boolean(myRsvpResult.data),
      },
    });
  } catch (error) {
    console.error('event detail failed:', error);
    return res.status(500).json({
      success: false,
      message: '伺服器忙碌中，請稍後再試。',
    });
  }
});

// 報名 RSVP：INSERT；未上架 / 已結束不可新報名
app.post('/api/events/:id/rsvp', async (req, res) => {
  let identity;
  try {
    identity = await authenticateLineIdentity(req);
  } catch (error) {
    return handleAuthOrServerError(res, error, 'event rsvp auth failed');
  }

  if (!supabaseAdmin) {
    return res.status(500).json({
      success: false,
      message: 'Supabase Service Role 尚未完成設定。',
    });
  }

  const eventId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(eventId) || eventId <= 0) {
    return res.status(400).json({
      success: false,
      message: '活動編號不正確。',
    });
  }

  try {
    const { data: eventRow, error: fetchError } = await supabaseAdmin
      .from('campaign_events')
      .select('id, title, start_at, is_published')
      .eq('id', eventId)
      .single();

    if (fetchError || !eventRow) {
      const code = fetchError && fetchError.code;
      if (code === 'PGRST116') {
        return res.status(404).json({
          success: false,
          message: '找不到這筆活動。',
        });
      }
      console.error('event rsvp fetch failed:', fetchError);
      return res.status(500).json({
        success: false,
        message: '報名處理失敗，請稍後再試。',
      });
    }

    if (!eventRow.is_published) {
      return res.status(400).json({
        success: false,
        message: '此活動尚未上架，無法報名。',
      });
    }

    // 已結束不可「新」報名（start_at < now）
    const nowIso = new Date().toISOString();
    if (new Date(eventRow.start_at) < new Date(nowIso)) {
      return res.status(400).json({
        success: false,
        message: '此活動已結束，無法報名。',
      });
    }

    const { data: inserted, error: insertError } = await supabaseAdmin
      .from('event_rsvps')
      .insert([
        {
          event_id: eventId,
          line_user_id: identity.lineUserId,
        },
      ])
      .select('id')
      .maybeSingle();

    if (insertError) {
      // UNIQUE 衝突 = 已報名
      if (insertError.code === '23505') {
        return res.status(409).json({
          success: false,
          message: '您已經報名此活動。',
        });
      }
      console.error('event rsvp insert failed:', insertError);
      return res.status(500).json({
        success: false,
        message: '報名失敗，請稍後再試。',
      });
    }

    if (!inserted) {
      // maybeSingle 回傳 null 也代表已存在（INSERT ... ON CONFLICT 不適用，這裡用直插）
      return res.status(409).json({
        success: false,
        message: '您已經報名此活動。',
      });
    }

    // rsvp_count 由 trigger 維護，回讀最新值
    const { data: fresh } = await supabaseAdmin
      .from('campaign_events')
      .select('rsvp_count')
      .eq('id', eventId)
      .single();

    // 管理員通知（fire-and-forget，失敗不擋里民）
    insertAdminNotification(
      'event_rsvp',
      '活動新報名',
      `「${eventRow.title || '活動'}」有新的報名`,
      'campaign_events',
      eventId
    );

    return res.status(201).json({
      success: true,
      message: '報名成功，期待與您相見。',
      data: {
        event_id: eventId,
        my_rsvp: true,
        rsvp_count: Number(fresh && fresh.rsvp_count) || 0,
      },
    });
  } catch (error) {
    console.error('event rsvp failed:', error);
    return res.status(500).json({
      success: false,
      message: '伺服器忙碌中，請稍後再試。',
    });
  }
});

// 取消報名 RSVP：DELETE；已結束「不擋」取消
app.delete('/api/events/:id/rsvp', async (req, res) => {
  let identity;
  try {
    identity = await authenticateLineIdentity(req);
  } catch (error) {
    return handleAuthOrServerError(res, error, 'event rsvp cancel auth failed');
  }

  if (!supabaseAdmin) {
    return res.status(500).json({
      success: false,
      message: 'Supabase Service Role 尚未完成設定。',
    });
  }

  const eventId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(eventId) || eventId <= 0) {
    return res.status(400).json({
      success: false,
      message: '活動編號不正確。',
    });
  }

  try {
    const { error: deleteError } = await supabaseAdmin
      .from('event_rsvps')
      .delete()
      .eq('event_id', eventId)
      .eq('line_user_id', identity.lineUserId);

    if (deleteError) {
      console.error('event rsvp cancel failed:', deleteError);
      return res.status(500).json({
        success: false,
        message: '取消報名失敗，請稍後再試。',
      });
    }

    const { data: fresh } = await supabaseAdmin
      .from('campaign_events')
      .select('rsvp_count')
      .eq('id', eventId)
      .single();

    return res.json({
      success: true,
      message: '已取消報名。',
      data: {
        event_id: eventId,
        my_rsvp: false,
        rsvp_count: Number(fresh && fresh.rsvp_count) || 0,
      },
    });
  } catch (error) {
    console.error('event rsvp cancel failed:', error);
    return res.status(500).json({
      success: false,
      message: '伺服器忙碌中，請稍後再試。',
    });
  }
});

// ============================================================================
// 報平安（safety）：里民端 API
// 規則：
//   1. 加入必須本人同意（LIFF ID Token 的 sub）
//   2. 一天只計一次簽到（台灣日期，後端計算）；已簽再按為冪等（200，不報錯）
//   3. 退出 = left_at 設時間（soft delete）；重新加入重設 baseline_date
//   4. 待關懷 = 活躍且今日未簽且 missing_days >= SAFETY_CARE_MISSING_DAYS（管理端計算）
// ============================================================================

const SAFETY_TAIPEI_TZ = 'Asia/Taipei';
const SAFETY_NAME_MAX_LENGTH = 20;
const SAFETY_NOTE_MAX_LENGTH = 200;
const SAFETY_SNOOZE_DAYS = 3;
const SAFETY_REJECT_REASON_MAX_LENGTH = 200;
// 待關懷門檻（日曆天）：距最後簽到日（或 baseline_date）>= 3 天才算待關懷。
// 例：週一簽過 → 週二(1)、週三(2) 不算 → 週四(3) 早上 09:00 才通知幹部、才進待關懷
// （chips 待關懷 / filter=care / 排序置頂 / cron admin 全讀 buildSafetyAdminItem 的 needs_care，單一事實來源）
const SAFETY_CARE_MISSING_DAYS = 3;

// 台灣時區的今天，回傳 'YYYY-MM-DD'（後端唯一可信的日期來源，不信前端）
function getTaipeiToday() {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('sv-SE', { timeZone: SAFETY_TAIPEI_TZ }).format(now);
  return parts; // 'YYYY-MM-DD'
}

function dateDaysDiff(fromDateStr, toDateStr) {
  const from = new Date(`${fromDateStr}T00:00:00Z`).getTime();
  const to = new Date(`${toDateStr}T00:00:00Z`).getTime();
  if (Number.isNaN(from) || Number.isNaN(to)) return 0;
  return Math.round((to - from) / 86400000);
}

// 台灣日期 + N 天，回傳 'YYYY-MM-DD'（暫不提醒幹部的到期日計算用）
function addDaysToTaipeiDate(dateStr, days) {
  const base = new Date(`${dateStr}T00:00:00Z`).getTime();
  if (Number.isNaN(base)) return null;
  return new Date(base + days * 86400000).toISOString().slice(0, 10);
}

// 與許願池同一套電話驗證：選填，空白直接通過；非空只檢查長度上限（30），不驗證格式
function sanitizeSafetyPhone(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return '';
  if (trimmed.length > 30) return null;
  return trimmed;
}

// 出生年選填（第四期申請制）：整數 1900 ~ 台北時區當年；空值通過
function sanitizeSafetyBirthYear(value) {
  if (value === undefined || value === null || value === '') return { ok: true, value: null };
  const n = Number(value);
  if (!Number.isInteger(n) || String(value).trim() === '') return { ok: false, value: null };
  const thisYear = Number(
    new Intl.DateTimeFormat('en-US', { timeZone: SAFETY_TAIPEI_TZ, year: 'numeric' }).format(new Date())
  );
  if (n < 1900 || n > thisYear) return { ok: false, value: null };
  return { ok: true, value: n };
}

// 查自己的活躍會員資料（left_at IS NULL；含 pending / rejected，供各端點自行判斷 approval_status）
async function findActiveSafetyMember(lineUserId) {
  const { data, error } = await supabaseAdmin
    .from('safety_members')
    .select(
      'id, line_user_id, display_name, phone, contact_name, contact_phone, joined_at, baseline_date, left_at, approval_status, applied_at, reviewed_at, reviewed_by, birth_year, reject_reason'
    )
    .eq('line_user_id', lineUserId)
    .is('left_at', null)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

function buildSafetyMemberData(row) {
  return {
    id: row.id,
    display_name: row.display_name || '',
    phone: row.phone || '',
    contact_name: row.contact_name || '',
    contact_phone: row.contact_phone || '',
    joined_at: row.joined_at,
    baseline_date: row.baseline_date,
    approval_status: row.approval_status || 'approved',
    applied_at: row.applied_at || null,
    birth_year: row.birth_year || null,
    reject_reason: row.reject_reason || null,
  };
}

// 連續簽到天數（顯示用，不存欄位、每次現算）：從今天（台北日期）往回數 safety_checkins，
// checkin_date 必須一天天相連，缺一天就停
// - 今天未簽 → 0（前端不顯示）；今天已簽 → 至少 1
// - 不跨過 baseline_date（核准/重新加入的起算日），更早的舊簽到不接
// - 只查本會員的列（member_id 過濾）
async function calculateSafetyStreak(memberId, baselineDate) {
  const today = getTaipeiToday();
  const { data, error } = await supabaseAdmin
    .from('safety_checkins')
    .select('checkin_date')
    .eq('member_id', memberId)
    .gte('checkin_date', baselineDate)
    .order('checkin_date', { ascending: false });
  if (error) throw error;

  const dates = new Set((data || []).map((row) => row.checkin_date));
  if (!dates.has(today)) return 0;

  let streak = 1;
  let cursor = addDaysToTaipeiDate(today, -1);
  while (cursor && cursor >= baselineDate && dates.has(cursor)) {
    streak += 1;
    cursor = addDaysToTaipeiDate(cursor, -1);
  }
  return streak;
}

// GET /api/safety/status：我的報平安狀態（第四期起回傳 approval_status 供前端切換四態）
// - 無列 / 已退出 → joined:false + approval_status:null（前端顯申請表單）
// - pending       → joined:false + approval_status:'pending'（審核中，不可簽到）
// - rejected      → joined:false + approval_status:'rejected' + reject_reason（可再申請）
// - approved      → joined:true（現有簽到 UI 不變）
app.get('/api/safety/status', async (req, res) => {
  let identity;
  try {
    identity = await authenticateLineIdentity(req);
  } catch (error) {
    return handleAuthOrServerError(res, error, 'safety status auth failed');
  }

  if (!supabaseAdmin) {
    return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未完成設定。' });
  }

  try {
    const today = getTaipeiToday();
    const member = await findActiveSafetyMember(identity.lineUserId);
    if (!member) {
      return res.json({
        success: true,
        data: {
          joined: false,
          member: null,
          approval_status: null,
          reject_reason: null,
          today,
          checked_in_today: false,
          today_checkin_at: null,
          last_checkin_date: null,
        },
      });
    }

    const approvalStatus = member.approval_status || 'approved';

    // pending / rejected：還不是有效會員，直接回組織資料（不查簽到）
    if (approvalStatus !== 'approved') {
      return res.json({
        success: true,
        data: {
          joined: false,
          member: buildSafetyMemberData(member),
          approval_status: approvalStatus,
          reject_reason: approvalStatus === 'rejected' ? member.reject_reason || '' : null,
          today,
          checked_in_today: false,
          today_checkin_at: null,
          last_checkin_date: null,
        },
      });
    }

    const { data: todayCheckin, error: todayError } = await supabaseAdmin
      .from('safety_checkins')
      .select('id, checkin_date, created_at')
      .eq('member_id', member.id)
      .eq('checkin_date', today)
      .maybeSingle();
    if (todayError) throw todayError;

    const { data: lastCheckin, error: lastError } = await supabaseAdmin
      .from('safety_checkins')
      .select('checkin_date')
      .eq('member_id', member.id)
      .order('checkin_date', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (lastError) throw lastError;

    // 連續簽到天數（顯示用）：今天未簽 = 0，前端不顯示
    const streak = await calculateSafetyStreak(member.id, member.baseline_date);

    return res.json({
      success: true,
      data: {
        joined: true,
        member: buildSafetyMemberData(member),
        approval_status: 'approved',
        reject_reason: null,
        today,
        checked_in_today: Boolean(todayCheckin),
        today_checkin_at: todayCheckin ? todayCheckin.created_at : null,
        last_checkin_date: lastCheckin ? lastCheckin.checkin_date : null,
        streak,
      },
    });
  } catch (error) {
    console.error('safety status failed:', error);
    return res.status(500).json({ success: false, message: '報平安狀態讀取失敗，請稍後再試。' });
  }
});

// POST /api/safety/join：送出加入申請（第四期申請制）
// - 已 approved 未退出 → 409 已加入（維持）
// - pending → 409 審核中（不可重複當新件）
// - rejected / 已退出 / 無列 → 同一列寫成 pending：更新表單資料、applied_at 重置、
//   清 reviewed_* 與 reject_reason；已退出者清 left_at 與殘留暫停（snooze_until）
// - baseline_date 不在此時重設（核准時才重設，避免核准前就算天數）
app.post('/api/safety/join', async (req, res) => {
  let identity;
  try {
    identity = await authenticateLineIdentity(req);
  } catch (error) {
    return handleAuthOrServerError(res, error, 'safety join auth failed');
  }

  if (!supabaseAdmin) {
    return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未完成設定。' });
  }

  const displayName = String((req.body && req.body.display_name) || '').trim();
  if (!displayName || displayName.length > SAFETY_NAME_MAX_LENGTH) {
    return res.status(400).json({ success: false, message: `請填寫稱呼（${SAFETY_NAME_MAX_LENGTH} 字以內）。` });
  }

  const phone = sanitizeSafetyPhone(req.body && req.body.phone);
  if (phone === null) {
    return res.status(400).json({ success: false, message: '您的電話長度過長，請檢查後再送出。' });
  }
  const contactName = String((req.body && req.body.contact_name) || '').trim().slice(0, SAFETY_NAME_MAX_LENGTH);
  const contactPhone = sanitizeSafetyPhone(req.body && req.body.contact_phone);
  if (contactPhone === null) {
    return res.status(400).json({ success: false, message: '聯絡人電話長度過長，請檢查後再送出。' });
  }
  const birthYearCheck = sanitizeSafetyBirthYear(req.body && req.body.birth_year);
  if (!birthYearCheck.ok) {
    return res.status(400).json({ success: false, message: '出生年請填西元年（1900 至今年），或留空。' });
  }

  try {
    const today = getTaipeiToday();
    const nowIso = new Date().toISOString();

    // 撈自己的列（left_at IS NULL，含 pending / rejected）
    const existing = await findActiveSafetyMember(identity.lineUserId);
    if (existing) {
      if (existing.approval_status === 'approved') {
        return res.status(409).json({ success: false, message: '您已加入報平安。' });
      }
      if (existing.approval_status === 'pending') {
        return res.status(409).json({ success: false, message: '申請審核中，請耐心等候幹部確認。' });
      }
      // rejected：同一列重送（更新表單資料、重置申請時間、清審核紀錄）
    }

    // 查是否有退出紀錄（同一人同一列；再申請同樣走 pending）
    let leftMember = null;
    if (!existing) {
      const { data: leftRow, error: findError } = await supabaseAdmin
        .from('safety_members')
        .select('id, left_at')
        .eq('line_user_id', identity.lineUserId)
        .not('left_at', 'is', null)
        .maybeSingle();
      if (findError) throw findError;
      leftMember = leftRow;
    }

    // 申請 payload（pending 起點）
    const applicationFields = {
      display_name: displayName,
      phone: phone || null,
      contact_name: contactName || null,
      contact_phone: contactPhone || null,
      birth_year: birthYearCheck.value,
      approval_status: 'pending',
      applied_at: nowIso,
      reviewed_at: null,
      reviewed_by: null,
      reject_reason: null,
    };

    let row;
    if (existing || leftMember) {
      const targetId = existing ? existing.id : leftMember.id;
      const { data: updated, error: updateError } = await supabaseAdmin
        .from('safety_members')
        .update({
          ...applicationFields,
          left_at: null,
          admin_notify_snooze_until: null,
        })
        .eq('id', targetId)
        .select('id, display_name, phone, contact_name, contact_phone, joined_at, baseline_date, left_at, approval_status, applied_at, birth_year, reject_reason')
        .single();
      if (updateError) throw updateError;
      row = updated;
    } else {
      const { data: inserted, error: insertError } = await supabaseAdmin
        .from('safety_members')
        .insert([
          {
            line_user_id: identity.lineUserId,
            ...applicationFields,
            baseline_date: today,
          },
        ])
        .select('id, display_name, phone, contact_name, contact_phone, joined_at, baseline_date, left_at, approval_status, applied_at, birth_year, reject_reason')
        .single();
      if (insertError) {
        // UNIQUE 衝突 = 並發重複申請
        if (insertError.code === '23505') {
          return res.status(409).json({ success: false, message: '申請已送出或審核中，請勿重複送出。' });
        }
        throw insertError;
      }
      row = inserted;
    }

    // 管理員通知（fire-and-forget，失敗不擋里民）
    insertAdminNotification(
      'safety_pending',
      '報平安待審核',
      `「${displayName}」申請加入報平安`,
      'safety_members',
      row.id
    );

    return res.status(201).json({
      success: true,
      message: '申請已送出，幹部審核通過後即可開始天天報平安。',
      data: {
        joined: false,
        member: buildSafetyMemberData(row),
        approval_status: 'pending',
        reject_reason: null,
        today,
        checked_in_today: false,
        today_checkin_at: null,
        last_checkin_date: null,
      },
    });
  } catch (error) {
    console.error('safety join failed:', error);
    return res.status(500).json({ success: false, message: '送出申請失敗，請稍後再試。' });
  }
});

// PATCH /api/safety/profile：修改稱呼/電話/聯絡人
app.patch('/api/safety/profile', async (req, res) => {
  let identity;
  try {
    identity = await authenticateLineIdentity(req);
  } catch (error) {
    return handleAuthOrServerError(res, error, 'safety profile auth failed');
  }

  if (!supabaseAdmin) {
    return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未完成設定。' });
  }

  const body = req.body || {};
  const hasAnyField =
    body.display_name !== undefined ||
    body.phone !== undefined ||
    body.contact_name !== undefined ||
    body.contact_phone !== undefined;
  if (!hasAnyField) {
    return res.status(400).json({ success: false, message: '沒有可更新的欄位。' });
  }

  const patch = {};
  if (body.display_name !== undefined) {
    const displayName = String(body.display_name || '').trim();
    if (!displayName || displayName.length > SAFETY_NAME_MAX_LENGTH) {
      return res.status(400).json({ success: false, message: `稱呼需為 1-${SAFETY_NAME_MAX_LENGTH} 字。` });
    }
    patch.display_name = displayName;
  }
  if (body.phone !== undefined) {
    const phone = sanitizeSafetyPhone(body.phone);
    if (phone === null) {
      return res.status(400).json({ success: false, message: '您的電話長度過長，請檢查後再送出。' });
    }
    patch.phone = phone || null;
  }
  if (body.contact_name !== undefined) {
    const contactName = String(body.contact_name || '').trim();
    if (contactName.length > SAFETY_NAME_MAX_LENGTH) {
      return res.status(400).json({ success: false, message: `聯絡人姓名需為 ${SAFETY_NAME_MAX_LENGTH} 字以內。` });
    }
    patch.contact_name = contactName || null;
  }
  if (body.contact_phone !== undefined) {
    const contactPhone = sanitizeSafetyPhone(body.contact_phone);
    if (contactPhone === null) {
      return res.status(400).json({ success: false, message: '聯絡人電話長度過長，請檢查後再送出。' });
    }
    patch.contact_phone = contactPhone || null;
  }

  try {
    const member = await findActiveSafetyMember(identity.lineUserId);
    if (!member) {
      return res.status(404).json({ success: false, message: '您尚未加入報平安。' });
    }
    // 僅已核准會員可改資料；pending 期間不開放編輯（要改請重送申請），rejected 同
    if (member.approval_status !== 'approved') {
      return res.status(403).json({ success: false, message: '申請審核中或未通過，暫時無法修改資料。' });
    }

    const { data: updated, error } = await supabaseAdmin
      .from('safety_members')
      .update(patch)
      .eq('id', member.id)
      .select('id, display_name, phone, contact_name, contact_phone, joined_at, baseline_date, left_at')
      .single();
    if (error) throw error;

    return res.json({ success: true, message: '設定已更新。', data: { member: buildSafetyMemberData(updated) } });
  } catch (error) {
    console.error('safety profile failed:', error);
    return res.status(500).json({ success: false, message: '更新設定失敗，請稍後再試。' });
  }
});

// POST /api/safety/checkin：今日簽到（冪等：已簽再按回 200，不報錯不重複計次）
app.post('/api/safety/checkin', async (req, res) => {
  let identity;
  try {
    identity = await authenticateLineIdentity(req);
  } catch (error) {
    return handleAuthOrServerError(res, error, 'safety checkin auth failed');
  }

  if (!supabaseAdmin) {
    return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未完成設定。' });
  }

  try {
    const today = getTaipeiToday();
    const member = await findActiveSafetyMember(identity.lineUserId);
    if (!member) {
      return res.status(404).json({ success: false, message: '您尚未加入報平安。' });
    }
    if (member.approval_status === 'pending') {
      return res.status(403).json({ success: false, message: '申請審核中，幹部確認通過後即可簽到。' });
    }
    if (member.approval_status === 'rejected') {
      return res.status(403).json({ success: false, message: '申請尚未通過，暫時無法簽到。' });
    }

    // 已簽：冪等回 200
    const { data: existing, error: findError } = await supabaseAdmin
      .from('safety_checkins')
      .select('id, checkin_date, created_at')
      .eq('member_id', member.id)
      .eq('checkin_date', today)
      .maybeSingle();
    if (findError) throw findError;
    if (existing) {
      const streak = await calculateSafetyStreak(member.id, member.baseline_date);
      return res.json({
        success: true,
        message: '今天已經報過平安囉。',
        data: { already_checked_in: true, checkin_date: existing.checkin_date, checkin_at: existing.created_at, streak },
      });
    }

    const { data: inserted, error: insertError } = await supabaseAdmin
      .from('safety_checkins')
      .insert([{ member_id: member.id, checkin_date: today }])
      .select('id, checkin_date, created_at')
      .single();
    if (insertError) {
      // UNIQUE 衝突 = 並發重複簽到，視為已簽（冪等）
      if (insertError.code === '23505') {
        const { data: again } = await supabaseAdmin
          .from('safety_checkins')
          .select('id, checkin_date, created_at')
          .eq('member_id', member.id)
          .eq('checkin_date', today)
          .maybeSingle();
        const streak = await calculateSafetyStreak(member.id, member.baseline_date);
        return res.json({
          success: true,
          message: '今天已經報過平安囉。',
          data: { already_checked_in: true, checkin_date: again ? again.checkin_date : today, checkin_at: again ? again.created_at : null, streak },
        });
      }
      throw insertError;
    }

    const streak = await calculateSafetyStreak(member.id, member.baseline_date);
    return res.status(201).json({
      success: true,
      message: '已記錄您今天平安，謝謝。',
      data: { already_checked_in: false, checkin_date: inserted.checkin_date, checkin_at: inserted.created_at, streak },
    });
  } catch (error) {
    console.error('safety checkin failed:', error);
    return res.status(500).json({ success: false, message: '簽到失敗，請稍後再試。' });
  }
});

// DELETE /api/safety/membership：退出報平安（soft delete；簽到歷史保留）
app.delete('/api/safety/membership', async (req, res) => {
  let identity;
  try {
    identity = await authenticateLineIdentity(req);
  } catch (error) {
    return handleAuthOrServerError(res, error, 'safety leave auth failed');
  }

  if (!supabaseAdmin) {
    return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未完成設定。' });
  }

  try {
    const member = await findActiveSafetyMember(identity.lineUserId);
    if (!member) {
      return res.status(404).json({ success: false, message: '您尚未加入報平安。' });
    }
    // 僅已核准會員可退出；pending 無退出概念（第一期無撤回申請功能）
    if (member.approval_status !== 'approved') {
      return res.status(403).json({ success: false, message: '申請審核中或未通過，無需退出。' });
    }

    const { error } = await supabaseAdmin
      .from('safety_members')
      .update({ left_at: new Date().toISOString() })
      .eq('id', member.id)
      .is('left_at', null);
    if (error) throw error;

    return res.json({ success: true, message: '已退出報平安，您的資料不再出現在關懷名單。' });
  } catch (error) {
    console.error('safety leave failed:', error);
    return res.status(500).json({ success: false, message: '退出失敗，請稍後再試。' });
  }
});

app.post('/api/feedback/upload-urls', async (req, res) => {
  let identity;
  try {
    identity = await authenticateLineIdentity(req);
  } catch (error) {
    return handleAuthOrServerError(res, error, 'upload-urls auth failed');
  }

  if (!supabaseAdmin) {
    return res.status(500).json({
      success: false,
      message: 'Supabase Service Role 尚未設定，照片上傳功能暫時無法使用。',
    });
  }

  const rawCount = Number(req.body && req.body.count);
  const photoCount = Number.isInteger(rawCount) ? rawCount : 1;
  if (!Number.isInteger(photoCount) || photoCount < 1 || photoCount > 3) {
    return res.status(400).json({
      success: false,
      message: '照片數量須為 1 至 3 張。',
    });
  }

  const tempGroupId = 'tmp_' + generateUuidSafe();
  try {
    const uploadItems = [];
    for (let i = 0; i < photoCount; i += 1) {
      const fileUuid = generateUuidSafe();
      const storagePath = buildPhotoStoragePath(identity.lineUserId, tempGroupId, fileUuid);
      const { data, error } = await supabaseAdmin.storage
        .from(STORAGE_BUCKET_WISH_PHOTOS)
        .createSignedUploadUrl(storagePath);
      if (error || !data) {
        console.error('Signed upload URL creation failed:', error);
        return res.status(500).json({
          success: false,
          message: '照片上傳金鑰產生失敗，請稍後再試。',
        });
      }
      uploadItems.push({
        sort_order: i,
        storage_path: storagePath,
        upload_url: data.signedUrl || data.url,
        file_uuid: fileUuid,
        upload_token: data.token || null,
        expected_content_type: 'image/webp',
      });
    }

    return res.json({
      success: true,
      message: '照片上傳金鑰已核發，請在 10 分鐘內完成上傳。',
      data: {
        temp_group_id: tempGroupId,
        bucket: STORAGE_BUCKET_WISH_PHOTOS,
        expires_in_seconds: SIGNED_UPLOAD_URL_EXPIRES_IN,
        uploads: uploadItems,
      },
    });
  } catch (error) {
    console.error('upload-urls failed:', error);
    return res.status(500).json({
      success: false,
      message: '照片上傳準備失敗，請稍後再試。',
    });
  }
});

app.post('/api/feedback', async (req, res) => {
  let identity;
  try {
    identity = await authenticateLineIdentity(req);
  } catch (error) {
    return handleAuthOrServerError(res, error, 'feedback auth failed');
  }

  if (!supabaseAdmin) {
    return res.status(500).json({
      success: false,
      message: 'Supabase Service Role 尚未完成設定。',
    });
  }

  const payload = normalizeFeedbackPayload(req.body || {}, identity.lineUserId);
  if (!payload.success) {
    return res.status(400).json(payload);
  }

  const photoEntries = Array.isArray(req.body && req.body.photos) ? req.body.photos : [];
  if (photoEntries.length > 3) {
    return res.status(400).json({
      success: false,
      message: '照片最多 3 張，請重新調整後再送出。',
    });
  }

  const normalizedPhotos = photoEntries
    .map((entry, idx) => {
      const storagePath = String((entry && entry.storage_path) || '').trim();
      const fileName = String((entry && entry.file_name) || (entry && entry.original_name) || '').slice(0, 200);
      const contentType = String((entry && entry.content_type) || 'image/webp').slice(0, 100);
      if (!storagePath) return null;
      const pathPrefix = `${identity.lineUserId.replace(/[^A-Za-z0-9_-]/g, '')}/`;
      if (!storagePath.startsWith(pathPrefix) || !storagePath.endsWith('.webp')) {
        return null;
      }
      const rawOrder = Number.isInteger(entry && entry.sort_order) ? entry.sort_order : idx;
      return {
        sort_order: Number.isInteger(rawOrder) && rawOrder >= 1 ? rawOrder : idx + 1,
        storage_path: storagePath,
        file_name: fileName,
        content_type: contentType,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.sort_order - b.sort_order);

  try {
    const feedbackRow = {
      ...payload.data,
      status: '已收到',
      photo_count: normalizedPhotos.length,
      has_photos: normalizedPhotos.length > 0,
    };

    const { data: insertedFeedback, error: insertFeedbackError } = await supabaseAdmin
      .from('user_feedback')
      .insert([feedbackRow])
      .select('id, created_at, status')
      .single();

    if (insertFeedbackError || !insertedFeedback) {
      console.error('user_feedback insert failed:', insertFeedbackError);
      return res.status(500).json({
        success: false,
        message: '反映內容儲存失敗，請稍後再試一次。',
      });
    }

    const feedbackId = insertedFeedback.id;
    const photoRows = normalizedPhotos.map((p) => ({
      line_user_id: identity.lineUserId,
      feedback_id: feedbackId,
      bucket_name: STORAGE_BUCKET_WISH_PHOTOS,
      sort_order: p.sort_order,
      storage_path: p.storage_path,
      file_name: p.file_name,
      content_type: p.content_type || 'image/webp',
    }));

    let photoInsertResult = { error: null };
    if (photoRows.length > 0) {
      photoInsertResult = await supabaseAdmin
        .from('user_feedback_photos')
        .insert(photoRows);
    }

    const statusLogInsert = await supabaseAdmin
      .from('user_feedback_status_logs')
      .insert([
        {
          feedback_id: feedbackId,
          status: '已收到',
          note: '系統建立初始狀態',
          changed_at: new Date().toISOString(),
        },
      ]);

    if (photoInsertResult.error) {
      console.error('user_feedback_photos insert failed:', photoInsertResult.error);
    }
    if (statusLogInsert.error) {
      console.error('user_feedback_status_logs insert failed:', statusLogInsert.error);
    }

    // 管理員通知（fire-and-forget，失敗不擋里民）
    insertAdminNotification(
      'feedback_new',
      '新反映',
      buildFeedbackNotificationSummary(payload.data.user_name, payload.data.content),
      'user_feedback',
      feedbackId
    );

    return res.status(201).json({
      success: true,
      message: '感謝您的反映，我們已收到並會儘速處理。',
      data: {
        id: feedbackId,
        created_at: insertedFeedback.created_at,
        status: insertedFeedback.status,
        photo_count: normalizedPhotos.length,
      },
    });
  } catch (error) {
    console.error('feedback submit failed:', error);
    return res.status(500).json({
      success: false,
      message: '伺服器忙碌中，請稍後再試。',
    });
  }
});

app.get('/api/my-feedback', async (req, res) => {
  let identity;
  try {
    identity = await authenticateLineIdentity(req);
  } catch (error) {
    return handleAuthOrServerError(res, error, 'my-feedback list auth failed');
  }

  if (!supabaseAdmin) {
    return res.status(500).json({
      success: false,
      message: 'Supabase Service Role 尚未完成設定。',
    });
  }

  const limit = Math.min(Number(req.query.limit) || 30, 100);
  const offset = Math.max(Number(req.query.offset) || 0, 0);

  try {
    const { data, error } = await supabaseAdmin
      .from('user_feedback')
      .select(
        `id, created_at, updated_at, last_status_at, category, content, status, photo_count, has_photos, reply_summary`
      )
      .eq('line_user_id', identity.lineUserId)
      .order('last_status_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (error) {
      console.error('my-feedback list fetch failed:', error);
      return res.status(500).json({
        success: false,
        message: '我的案件清單讀取失敗，請稍後再試。',
      });
    }

    const items = (data || []).map((row) => ({
      id: row.id,
      created_at: row.created_at,
      updated_at: row.updated_at,
      last_status_at: row.last_status_at,
      category: row.category,
      status: row.status,
      photo_count: Number(row.photo_count) || 0,
      has_photos: Boolean(row.has_photos),
      excerpt: buildExcerpt(row.content, 60),
      reply_summary: row.reply_summary ? buildExcerpt(row.reply_summary, 120) : null,
    }));

    return res.json({
      success: true,
      data: {
        items,
        pagination: {
          offset,
          limit,
          returned_count: items.length,
        },
      },
    });
  } catch (error) {
    console.error('my-feedback list failed:', error);
    return res.status(500).json({
      success: false,
      message: '伺服器忙碌中，請稍後再試。',
    });
  }
});

app.get('/api/my-feedback/:id', async (req, res) => {
  let identity;
  try {
    identity = await authenticateLineIdentity(req);
  } catch (error) {
    return handleAuthOrServerError(res, error, 'my-feedback detail auth failed');
  }

  if (!supabaseAdmin) {
    return res.status(500).json({
      success: false,
      message: 'Supabase Service Role 尚未完成設定。',
    });
  }

  const feedbackId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(feedbackId) || feedbackId <= 0) {
    return res.status(400).json({
      success: false,
      message: '反映編號不正確。',
    });
  }

  try {
    const { data: feedbackRow, error: fetchError } = await supabaseAdmin
      .from('user_feedback')
      .select(
        `id, line_user_id, user_name, phone, category, content, status, created_at, updated_at, last_status_at, photo_count, has_photos, reply_summary`
      )
      .eq('id', feedbackId)
      .single();

    if (fetchError || !feedbackRow) {
      const code = fetchError && fetchError.code;
      if (code === 'PGRST116') {
        return res.status(404).json({
          success: false,
          message: '找不到這筆反映紀錄。',
        });
      }
      console.error('my-feedback detail fetch failed:', fetchError);
      return res.status(500).json({
        success: false,
        message: '反映內容讀取失敗，請稍後再試。',
      });
    }

    if (feedbackRow.line_user_id !== identity.lineUserId) {
      return res.status(403).json({
        success: false,
        message: '您沒有權限檢視這筆反映內容。',
      });
    }

    const photosPromise = supabaseAdmin
      .from('user_feedback_photos')
      .select('id, sort_order, bucket_name, storage_path, file_name, content_type, created_at')
      .eq('feedback_id', feedbackId)
      .order('sort_order', { ascending: true });

    const statusLogsPromise = supabaseAdmin
      .from('user_feedback_status_logs')
      .select('id, status, note, changed_at')
      .eq('feedback_id', feedbackId)
      .order('changed_at', { ascending: true })
      .order('id', { ascending: true });

    const [photosResult, logsResult] = await Promise.all([photosPromise, statusLogsPromise]);
    if (photosResult.error) {
      console.error('user_feedback_photos select failed:', photosResult.error);
    }
    if (logsResult.error) {
      console.error('user_feedback_status_logs select failed:', logsResult.error);
    }

    const rawPhotos = (photosResult.data || []).filter(Boolean);
    const signedPhotos = [];
    for (const photo of rawPhotos) {
      let signedUrl = null;
      if (photo.storage_path) {
        try {
          const { data, error } = await supabaseAdmin.storage
            .from(STORAGE_BUCKET_WISH_PHOTOS)
            .createSignedUrl(photo.storage_path, SIGNED_READ_URL_EXPIRES_IN);
          if (!error && data) {
            signedUrl = data.signedUrl;
          }
        } catch (err) {
          console.error('photo signed URL error:', err.message);
        }
      }
      signedPhotos.push({
        id: photo.id,
        sort_order: photo.sort_order,
        bucket_name: photo.bucket_name || STORAGE_BUCKET_WISH_PHOTOS,
        file_name: photo.file_name || null,
        content_type: photo.content_type || 'image/webp',
        created_at: photo.created_at,
        storage_path: photo.storage_path,
        signed_url: signedUrl,
        expires_in_seconds: signedUrl ? SIGNED_READ_URL_EXPIRES_IN : null,
      });
    }

    const statusTimeline = (logsResult.data || []).filter(Boolean).map((log) => ({
      id: log.id,
      status: log.status,
      note: log.note || null,
      changed_at: log.changed_at,
    }));

    return res.json({
      success: true,
      data: {
        id: feedbackRow.id,
        category: feedbackRow.category,
        user_name: feedbackRow.user_name,
        phone: feedbackRow.phone,
        content: feedbackRow.content,
        status: feedbackRow.status,
        created_at: feedbackRow.created_at,
        updated_at: feedbackRow.updated_at,
        last_status_at: feedbackRow.last_status_at,
        photo_count: Number(feedbackRow.photo_count) || 0,
        has_photos: Boolean(feedbackRow.has_photos),
        reply_summary: feedbackRow.reply_summary || null,
        photos: signedPhotos,
        status_timeline: statusTimeline,
      },
    });
  } catch (error) {
    console.error('my-feedback detail failed:', error);
    return res.status(500).json({
      success: false,
      message: '伺服器忙碌中，請稍後再試。',
    });
  }
});

// ============================================================================
// 許願池後台管理 API
// 所有 /api/admin/* 路徑：
//   1. 必須驗證 LINE ID Token（與里民端同一個 authenticateLineIdentity）
//   2. 必須在 ADMIN_LINE_USER_IDS 白名單內
//   3. 一律使用 Service Role Key 存取資料
// 與里民端 /api/feedback、/api/my-feedback 權限完全分開
// ============================================================================

const ADMIN_FEEDBACK_STATUSES = ['已收到', '處理中', '已回覆', '已結案'];
const ADMIN_FEEDBACK_STATUS_SET = new Set(ADMIN_FEEDBACK_STATUSES);
const ADMIN_FEEDBACK_LIST_MAX_LIMIT = 100;
const ADMIN_FEEDBACK_LIST_DEFAULT_LIMIT = 30;
const ADMIN_FEEDBACK_SEARCH_MIN_LENGTH = 1;
const ADMIN_REPLY_SUMMARY_MAX_LENGTH = 2000;

app.get('/api/admin/me', async (req, res) => {
  let identity;
  try {
    identity = await authenticateLineIdentity(req);
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin/me auth failed');
  }

  if (!hasAdminWhitelist) {
    return res.status(403).json({
      success: false,
      message: '系統尚未設定管理員白名單。',
    });
  }

  const isAdmin = isAdminLineUserId(identity.lineUserId);
  return res.json({
    success: true,
    data: {
      is_admin: isAdmin,
      line_user_id: identity.lineUserId,
    },
  });
});

// ============================================================================
// 管理員通知 API（第一期：紅點 + 列表 + 已讀）
// 表：admin_notifications / admin_notification_reads（migration 008）
// ============================================================================

const ADMIN_NOTIFICATION_LIST_DEFAULT_LIMIT = 30;
const ADMIN_NOTIFICATION_LIST_MAX_LIMIT = 100;

// 共用：抓該管理員的未讀數（排除已讀列；reads 一人一通知一列 unique）
async function countAdminUnreadNotifications(lineUserId) {
  const { count, error } = await supabaseAdmin
    .from('admin_notifications')
    .select('id', { count: 'exact', head: true })
    .not(
      'id',
      'in',
      `(${await supabaseAdmin
        .from('admin_notification_reads')
        .select('notification_id')
        .eq('line_user_id', lineUserId)
        .then((r) => (r.data || []).map((x) => x.notification_id).join(',') || '-1')})`
    );
  if (error) throw error;
  return count || 0;
}

// GET /api/admin/notifications?unread=1&limit=30
// 回 items（含 is_read）+ unread_count
app.get('/api/admin/notifications', async (req, res) => {
  let identity;
  try {
    identity = await requireAdmin(req);
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin/notifications list auth failed');
  }

  if (!supabaseAdmin) {
    return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未完成設定。' });
  }

  try {
    const unreadOnly = req.query.unread === '1';
    const limit = Math.min(
      Math.max(Number(req.query.limit) || ADMIN_NOTIFICATION_LIST_DEFAULT_LIMIT, 1),
      ADMIN_NOTIFICATION_LIST_MAX_LIMIT
    );

    // 該管理員已讀集合
    const { data: readRows, error: readError } = await supabaseAdmin
      .from('admin_notification_reads')
      .select('notification_id')
      .eq('line_user_id', identity.lineUserId)
      .limit(1000);
    if (readError) throw readError;
    const readSet = new Set((readRows || []).map((r) => r.notification_id));

    const unreadCount = await countAdminUnreadNotifications(identity.lineUserId);

    // 列表：最新在前
    const { data: items, error: listError } = await supabaseAdmin
      .from('admin_notifications')
      .select('id, type, title, summary, ref_table, ref_id, created_at')
      .order('created_at', { ascending: false })
      .limit(limit * 2); // 多抓一些，未讀過濾後仍湊得到 limit
    if (listError) throw listError;

    const merged = (items || [])
      .map((row) => ({ ...row, is_read: readSet.has(row.id) }))
      .filter((row) => (unreadOnly ? !row.is_read : true))
      .slice(0, limit);

    return res.json({
      success: true,
      data: { items: merged, unread_count: unreadCount },
    });
  } catch (error) {
    console.error('admin/notifications list failed:', error);
    return res.status(500).json({ success: false, message: '通知列表讀取失敗，請稍後再試。' });
  }
});

// GET /api/admin/notifications/unread-count
app.get('/api/admin/notifications/unread-count', async (req, res) => {
  let identity;
  try {
    identity = await requireAdmin(req);
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin/notifications unread-count auth failed');
  }

  if (!supabaseAdmin) {
    return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未完成設定。' });
  }

  try {
    const unreadCount = await countAdminUnreadNotifications(identity.lineUserId);
    return res.json({ success: true, data: { unread_count: unreadCount } });
  } catch (error) {
    console.error('admin/notifications unread-count failed:', error);
    return res.status(500).json({ success: false, message: '未讀數讀取失敗，請稍後再試。' });
  }
});

// POST /api/admin/notifications/:id/read（冪等：已讀再按一樣 200）
app.post('/api/admin/notifications/:id/read', async (req, res) => {
  let identity;
  try {
    identity = await requireAdmin(req);
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin/notifications read auth failed');
  }

  if (!supabaseAdmin) {
    return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未完成設定。' });
  }

  const notificationId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(notificationId) || notificationId <= 0) {
    return res.status(400).json({ success: false, message: '通知編號不正確。' });
  }

  try {
    // 確認通知存在
    const { data: notification, error: fetchError } = await supabaseAdmin
      .from('admin_notifications')
      .select('id')
      .eq('id', notificationId)
      .maybeSingle();
    if (fetchError) throw fetchError;
    if (!notification) {
      return res.status(404).json({ success: false, message: '找不到這則通知。' });
    }

    // upsert 已讀（unique(notification_id, line_user_id) 衝突時忽略 = 冪等）
    const { error: upsertError } = await supabaseAdmin
      .from('admin_notification_reads')
      .upsert(
        [{ notification_id: notificationId, line_user_id: identity.lineUserId }],
        { onConflict: 'notification_id,line_user_id', ignoreDuplicates: true }
      );
    if (upsertError) throw upsertError;

    const unreadCount = await countAdminUnreadNotifications(identity.lineUserId);
    return res.json({ success: true, data: { unread_count: unreadCount } });
  } catch (error) {
    console.error('admin/notifications read failed:', error);
    return res.status(500).json({ success: false, message: '標記已讀失敗，請稍後再試。' });
  }
});

// POST /api/admin/notifications/read-all（把目前所有通知標已讀）
app.post('/api/admin/notifications/read-all', async (req, res) => {
  let identity;
  try {
    identity = await requireAdmin(req);
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin/notifications read-all auth failed');
  }

  if (!supabaseAdmin) {
    return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未完成設定。' });
  }

  try {
    // 抓該管理員未讀的通知 id
    const { data: readRows, error: readError } = await supabaseAdmin
      .from('admin_notification_reads')
      .select('notification_id')
      .eq('line_user_id', identity.lineUserId)
      .limit(5000);
    if (readError) throw readError;
    const readSet = new Set((readRows || []).map((r) => r.notification_id));

    const { data: allRows, error: listError } = await supabaseAdmin
      .from('admin_notifications')
      .select('id')
      .order('id', { ascending: false })
      .limit(5000);
    if (listError) throw listError;

    const unreadIds = (allRows || []).map((r) => r.id).filter((id) => !readSet.has(id));
    if (unreadIds.length > 0) {
      const rows = unreadIds.map((id) => ({ notification_id: id, line_user_id: identity.lineUserId }));
      // ignoreDuplicates：與並發已讀打架時忽略
      const { error: insertError } = await supabaseAdmin
        .from('admin_notification_reads')
        .upsert(rows, { onConflict: 'notification_id,line_user_id', ignoreDuplicates: true });
      if (insertError) throw insertError;
    }

    return res.json({ success: true, data: { unread_count: 0, marked: unreadIds.length } });
  } catch (error) {
    console.error('admin/notifications read-all failed:', error);
    return res.status(500).json({ success: false, message: '全部已讀失敗，請稍後再試。' });
  }
});

// 共用：撈 line_friends 的 LINE 頭像（picture_url），供管理端名稱前顯示頭像
// 僅供顯示補充用途：查詢失敗（如表尚未建立）回空 Map，不影響各 API 主流程
async function buildFriendAvatarMap(userIds) {
  const map = new Map();
  const ids = [...new Set((userIds || []).filter(Boolean))];
  if (!supabaseAdmin || ids.length === 0) return map;
  try {
    const { data, error } = await supabaseAdmin
      .from('line_friends')
      .select('line_user_id, picture_url')
      .in('line_user_id', ids);
    if (error) throw error;
    for (const row of (data || [])) {
      if (row.picture_url) map.set(row.line_user_id, row.picture_url);
    }
  } catch (error) {
    console.warn('line_friends avatar fetch failed:', error.message);
  }
  return map;
}

app.get('/api/admin/feedback', async (req, res) => {
  let identity;
  try {
    identity = await requireAdmin(req);
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin/feedback list auth failed');
  }

  if (!supabaseAdmin) {
    return res.status(500).json({
      success: false,
      message: 'Supabase Service Role 尚未完成設定。',
    });
  }

  const statusParam = String(req.query.status || '').trim();
  const searchQuery = String(req.query.q || '').trim();
  const limit = Math.min(
    Math.max(Number(req.query.limit) || ADMIN_FEEDBACK_LIST_DEFAULT_LIMIT, 1),
    ADMIN_FEEDBACK_LIST_MAX_LIMIT
  );
  const offset = Math.max(Number(req.query.offset) || 0, 0);

  const filterStatus =
    statusParam && statusParam !== '全部' && ADMIN_FEEDBACK_STATUS_SET.has(statusParam)
      ? statusParam
      : null;

  try {
    let query = supabaseAdmin
      .from('user_feedback')
      .select(
        'id, created_at, updated_at, last_status_at, line_user_id, user_name, phone, category, content, status, photo_count, has_photos, reply_summary',
        { count: 'exact' }
      )
      .order('last_status_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false });

    if (filterStatus) {
      query = query.eq('status', filterStatus);
    }

    if (searchQuery.length >= ADMIN_FEEDBACK_SEARCH_MIN_LENGTH) {
      const sanitized = searchQuery.replace(/[%_]/g, (m) => '\\' + m);
      const pattern = `%${sanitized}%`;
      query = query.or(
        `user_name.ilike.${pattern},phone.ilike.${pattern},content.ilike.${pattern}`
      );
    }

    query = query.range(offset, offset + limit - 1);

    const { data, error, count } = await query;

    if (error) {
      console.error('admin/feedback list fetch failed:', error);
      return res.status(500).json({
        success: false,
        message: '反映列表讀取失敗，請稍後再試。',
      });
    }

    // 名稱前頭像：line_friends 的 LINE 頭像（失敗不影響列表）
    const avatarMap = await buildFriendAvatarMap((data || []).map((row) => row.line_user_id));

    const items = (data || []).map((row) => ({
      id: row.id,
      created_at: row.created_at,
      updated_at: row.updated_at,
      last_status_at: row.last_status_at,
      user_name: row.user_name || '',
      phone: row.phone || '',
      category: row.category,
      status: row.status,
      photo_count: Number(row.photo_count) || 0,
      has_photos: Boolean(row.has_photos),
      excerpt: buildExcerpt(row.content, 80),
      reply_summary: row.reply_summary ? buildExcerpt(row.reply_summary, 120) : null,
      avatar: avatarMap.get(row.line_user_id) || null,
    }));

    // 同時撈各狀態數量給前端顯示 chips
    const countsPromise = supabaseAdmin
      .from('user_feedback')
      .select('status', { count: 'exact', head: true });

    const [allCountRes, receivedCountRes, processingRes, repliedRes, closedRes] =
      await Promise.all([
        countsPromise,
        supabaseAdmin
          .from('user_feedback')
          .select('status', { count: 'exact', head: true })
          .eq('status', '已收到'),
        supabaseAdmin
          .from('user_feedback')
          .select('status', { count: 'exact', head: true })
          .eq('status', '處理中'),
        supabaseAdmin
          .from('user_feedback')
          .select('status', { count: 'exact', head: true })
          .eq('status', '已回覆'),
        supabaseAdmin
          .from('user_feedback')
          .select('status', { count: 'exact', head: true })
          .eq('status', '已結案'),
      ]);

    return res.json({
      success: true,
      data: {
        items,
        pagination: {
          offset,
          limit,
          returned_count: items.length,
          total_count: Number(count) || 0,
        },
        counts: {
          全部: Number(allCountRes.count) || 0,
          已收到: Number(receivedCountRes.count) || 0,
          處理中: Number(processingRes.count) || 0,
          已回覆: Number(repliedRes.count) || 0,
          已結案: Number(closedRes.count) || 0,
        },
        applied_filters: {
          status: filterStatus || '全部',
          q: searchQuery || null,
        },
      },
    });
  } catch (error) {
    console.error('admin/feedback list failed:', error);
    return res.status(500).json({
      success: false,
      message: '伺服器忙碌中，請稍後再試。',
    });
  }
});

app.get('/api/admin/feedback/:id', async (req, res) => {
  let identity;
  try {
    identity = await requireAdmin(req);
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin/feedback detail auth failed');
  }

  if (!supabaseAdmin) {
    return res.status(500).json({
      success: false,
      message: 'Supabase Service Role 尚未完成設定。',
    });
  }

  const feedbackId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(feedbackId) || feedbackId <= 0) {
    return res.status(400).json({
      success: false,
      message: '反映編號不正確。',
    });
  }

  try {
    const { data: feedbackRow, error: fetchError } = await supabaseAdmin
      .from('user_feedback')
      .select(
        'id, line_user_id, user_name, phone, category, content, status, created_at, updated_at, last_status_at, photo_count, has_photos, reply_summary'
      )
      .eq('id', feedbackId)
      .single();

    if (fetchError || !feedbackRow) {
      const code = fetchError && fetchError.code;
      if (code === 'PGRST116') {
        return res.status(404).json({
          success: false,
          message: '找不到這筆反映紀錄。',
        });
      }
      console.error('admin/feedback detail fetch failed:', fetchError);
      return res.status(500).json({
        success: false,
        message: '反映內容讀取失敗，請稍後再試。',
      });
    }

    const photosPromise = supabaseAdmin
      .from('user_feedback_photos')
      .select(
        'id, sort_order, bucket_name, storage_path, file_name, content_type, created_at'
      )
      .eq('feedback_id', feedbackId)
      .order('sort_order', { ascending: true });

    const statusLogsPromise = supabaseAdmin
      .from('user_feedback_status_logs')
      .select('id, status, note, changed_by, changed_at')
      .eq('feedback_id', feedbackId)
      .order('changed_at', { ascending: true })
      .order('id', { ascending: true });

    const [photosResult, logsResult] = await Promise.all([
      photosPromise,
      statusLogsPromise,
    ]);

    if (photosResult.error) {
      console.error('admin photos select failed:', photosResult.error);
    }
    if (logsResult.error) {
      console.error('admin status_logs select failed:', logsResult.error);
    }

    const rawPhotos = (photosResult.data || []).filter(Boolean);
    const signedPhotos = [];
    for (const photo of rawPhotos) {
      let signedUrl = null;
      if (photo.storage_path) {
        try {
          const { data, error } = await supabaseAdmin.storage
            .from(STORAGE_BUCKET_WISH_PHOTOS)
            .createSignedUrl(photo.storage_path, SIGNED_READ_URL_EXPIRES_IN);
          if (!error && data) {
            signedUrl = data.signedUrl;
          }
        } catch (err) {
          console.error('admin photo signed URL error:', err.message);
        }
      }
      signedPhotos.push({
        id: photo.id,
        sort_order: photo.sort_order,
        bucket_name: photo.bucket_name || STORAGE_BUCKET_WISH_PHOTOS,
        file_name: photo.file_name || null,
        content_type: photo.content_type || 'image/webp',
        created_at: photo.created_at,
        storage_path: photo.storage_path,
        signed_url: signedUrl,
        expires_in_seconds: signedUrl ? SIGNED_READ_URL_EXPIRES_IN : null,
      });
    }

    const statusLogs = (logsResult.data || []).filter(Boolean).map((log) => ({
      id: log.id,
      status: log.status,
      note: log.note || null,
      changed_by: log.changed_by || null,
      changed_at: log.changed_at,
    }));

    // 名稱前頭像：line_friends 的 LINE 頭像（失敗不影響詳情）
    const avatarMap = await buildFriendAvatarMap([feedbackRow.line_user_id]);

    return res.json({
      success: true,
      data: {
        id: feedbackRow.id,
        line_user_id: feedbackRow.line_user_id,
        category: feedbackRow.category,
        user_name: feedbackRow.user_name || '',
        phone: feedbackRow.phone || '',
        content: feedbackRow.content,
        status: feedbackRow.status,
        created_at: feedbackRow.created_at,
        updated_at: feedbackRow.updated_at,
        last_status_at: feedbackRow.last_status_at,
        photo_count: Number(feedbackRow.photo_count) || 0,
        has_photos: Boolean(feedbackRow.has_photos),
        reply_summary: feedbackRow.reply_summary || null,
        avatar: avatarMap.get(feedbackRow.line_user_id) || null,
        photos: signedPhotos,
        status_logs: statusLogs,
      },
    });
  } catch (error) {
    console.error('admin/feedback detail failed:', error);
    return res.status(500).json({
      success: false,
      message: '伺服器忙碌中，請稍後再試。',
    });
  }
});

app.patch('/api/admin/feedback/:id', async (req, res) => {
  let identity;
  try {
    identity = await requireAdmin(req);
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin/feedback patch auth failed');
  }

  if (!supabaseAdmin) {
    return res.status(500).json({
      success: false,
      message: 'Supabase Service Role 尚未完成設定。',
    });
  }

  const feedbackId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(feedbackId) || feedbackId <= 0) {
    return res.status(400).json({
      success: false,
      message: '反映編號不正確。',
    });
  }

  const body = req.body || {};
  const hasStatus = Object.prototype.hasOwnProperty.call(body, 'status');
  const hasReply = Object.prototype.hasOwnProperty.call(body, 'reply_summary');

  if (!hasStatus && !hasReply) {
    return res.status(400).json({
      success: false,
      message: '請至少提供狀態或回覆內容其中一項。',
    });
  }

  let nextStatus = null;
  if (hasStatus) {
    nextStatus = String(body.status || '').trim();
    if (!ADMIN_FEEDBACK_STATUS_SET.has(nextStatus)) {
      return res.status(400).json({
        success: false,
        message: '狀態值不正確，僅接受：已收到 / 處理中 / 已回覆 / 已結案。',
      });
    }
  }

  let nextReplySummary = null;
  let shouldUpdateReply = false;
  if (hasReply) {
    shouldUpdateReply = true;
    nextReplySummary = String(body.reply_summary || '').trim();
    if (nextReplySummary.length > ADMIN_REPLY_SUMMARY_MAX_LENGTH) {
      return res.status(400).json({
        success: false,
        message: `回覆內容長度不得超過 ${ADMIN_REPLY_SUMMARY_MAX_LENGTH} 字。`,
      });
    }
  }

  try {
    const { data: currentRow, error: fetchError } = await supabaseAdmin
      .from('user_feedback')
      .select('id, status, reply_summary')
      .eq('id', feedbackId)
      .single();

    if (fetchError || !currentRow) {
      const code = fetchError && fetchError.code;
      if (code === 'PGRST116') {
        return res.status(404).json({
          success: false,
          message: '找不到這筆反映紀錄。',
        });
      }
      console.error('admin patch fetch failed:', fetchError);
      return res.status(500).json({
        success: false,
        message: '案件讀取失敗，請稍後再試。',
      });
    }

    const nowIso = new Date().toISOString();
    const updatePayload = {
      updated_at: nowIso,
      last_status_at: nowIso,
    };

    if (nextStatus) {
      updatePayload.status = nextStatus;
    }
    if (shouldUpdateReply) {
      updatePayload.reply_summary = nextReplySummary || null;
    }

    const { data: updatedRow, error: updateError } = await supabaseAdmin
      .from('user_feedback')
      .update(updatePayload)
      .eq('id', feedbackId)
      .select(
        'id, status, reply_summary, updated_at, last_status_at, photo_count, has_photos'
      )
      .single();

    if (updateError || !updatedRow) {
      console.error('admin patch update failed:', updateError);
      return res.status(500).json({
        success: false,
        message: '反映狀態更新失敗，請稍後再試。',
      });
    }

    // 寫入狀態歷程。若同時變更狀態與回覆，note 以回覆為主；若只變更狀態，則記錄狀態說明。
    const logStatus = nextStatus || currentRow.status;
    let logNote = null;
    if (shouldUpdateReply) {
      logNote = nextReplySummary || null;
    } else if (nextStatus && nextStatus !== currentRow.status) {
      logNote = `狀態由「${currentRow.status}」變更為「${nextStatus}」`;
    }

    const statusLogInsert = await supabaseAdmin
      .from('user_feedback_status_logs')
      .insert([
        {
          feedback_id: feedbackId,
          status: logStatus,
          note: logNote,
          changed_by: identity.lineUserId,
          changed_at: nowIso,
        },
      ]);

    if (statusLogInsert.error) {
      console.error('admin status_logs insert failed:', statusLogInsert.error);
      // 主表已更新成功，不阻擋回應，但記錄錯誤
    }

    return res.json({
      success: true,
      message: '已儲存進度，里民端「我的案件」將同步顯示最新狀態。',
      data: {
        id: updatedRow.id,
        status: updatedRow.status,
        reply_summary: updatedRow.reply_summary || null,
        updated_at: updatedRow.updated_at,
        last_status_at: updatedRow.last_status_at,
      },
    });
  } catch (error) {
    console.error('admin patch failed:', error);
    return res.status(500).json({
      success: false,
      message: '伺服器忙碌中，請稍後再試。',
    });
  }
});

// ============================================
// 服務管理 API（管理員白名單）
// ============================================

app.delete('/api/admin/feedback/:id', async (req, res) => {
  let identity;
  try {
    identity = await requireAdmin(req);
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin/feedback delete auth failed');
  }

  if (!supabaseAdmin) {
    return res.status(500).json({
      success: false,
      message: 'Supabase Service Role 尚未完成設定。',
    });
  }

  const feedbackId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(feedbackId) || feedbackId <= 0) {
    return res.status(400).json({
      success: false,
      message: '反映編號不正確。',
    });
  }

  try {
    // 刪前確認該筆存在，並取出照片 storage_path（刪 Storage 用）
    const { data: target, error: fetchError } = await supabaseAdmin
      .from('user_feedback')
      .select('id, user_name, content')
      .eq('id', feedbackId)
      .maybeSingle();

    if (fetchError) {
      console.error('admin feedback delete fetch failed:', fetchError);
      return res.status(500).json({
        success: false,
        message: '案件讀取失敗，請稍後再試。',
      });
    }
    if (!target) {
      return res.status(404).json({
        success: false,
        message: '找不到這筆反映紀錄，可能已被刪除。',
      });
    }

    // 取出照片路徑（DB cascade 會刪 photos/status_logs，Storage 要手動刪）
    const { data: photos, error: photosError } = await supabaseAdmin
      .from('user_feedback_photos')
      .select('storage_path')
      .eq('feedback_id', feedbackId);

    if (photosError) {
      console.error('admin feedback delete photos fetch failed:', photosError);
      return res.status(500).json({
        success: false,
        message: '案件照片讀取失敗，請稍後再試。',
      });
    }

    const photoPaths = (photos || [])
      .map((p) => p.storage_path)
      .filter((p) => typeof p === 'string' && p.length > 0);

    // 刪主表（photos、status_logs 依 ON DELETE CASCADE 一併刪除）
    const { error: deleteError } = await supabaseAdmin
      .from('user_feedback')
      .delete()
      .eq('id', feedbackId);

    if (deleteError) {
      console.error('admin feedback delete failed:', deleteError);
      return res.status(500).json({
        success: false,
        message: '反映刪除失敗，請稍後再試。',
      });
    }

    // 刪 Storage 照片（主表已刪，Storage 失敗不擋回應，只記 log）
    if (photoPaths.length > 0) {
      const { error: removeError } = await supabaseAdmin.storage
        .from(STORAGE_BUCKET_WISH_PHOTOS)
        .remove(photoPaths);
      if (removeError) {
        console.error('Remove wish photos on feedback delete failed:', removeError);
      }
    }

    return res.json({
      success: true,
      message: '反映已刪除，照片與處理紀錄已一併移除。',
      data: {
        id: feedbackId,
        photo_count: photoPaths.length,
        deleted_by: identity.lineUserId,
      },
    });
  } catch (error) {
    console.error('admin feedback delete failed:', error);
    return res.status(500).json({
      success: false,
      message: '伺服器忙碌中，請稍後再試。',
    });
  }
});

// ============================================
// 服務管理 API（管理員白名單）
// ============================================

// 取得服務列表（含未上架、含封面 signed URL）
app.get('/api/admin/platforms', async (req, res) => {
  try {
    await requireAdmin(req);

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    const { data, error } = await supabaseAdmin
      .from('campaign_platforms')
      .select('id, sort_order, subtitle, title, description, icon, theme_color, agree_count, summary, content, cover_image_path, is_featured, is_published, created_at')
      .order('sort_order', { ascending: true });

    if (error) {
      console.error('admin platforms list failed:', error);
      return res.status(500).json({
        success: false,
        message: '服務列表讀取失敗，請稍後再試。',
      });
    }

    const withCovers = await Promise.all((data || []).map(async (p) => {
      const coverUrl = await getPlatformCoverSignedUrl(p.cover_image_path);
      const { cover_image_path, ...rest } = p;
      return { ...rest, cover_url: coverUrl };
    }));

    return res.json({
      success: true,
      data: withCovers,
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin platforms list failed:');
  }
});

// 取得單筆服務完整資料
app.get('/api/admin/platforms/:id', async (req, res) => {
  try {
    await requireAdmin(req);

    const platformId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(platformId) || platformId <= 0) {
      return res.status(400).json({
        success: false,
        message: '服務編號不正確。',
      });
    }

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    const { data, error } = await supabaseAdmin
      .from('campaign_platforms')
      .select('id, sort_order, subtitle, title, description, icon, theme_color, agree_count, summary, content, cover_image_path, is_featured, is_published, created_at')
      .eq('id', platformId)
      .single();

    if (error) {
      if (error.code === 'PGRST116') {
        return res.status(404).json({
          success: false,
          message: '找不到這筆服務。',
        });
      }
      console.error('admin platform detail failed:', error);
      return res.status(500).json({
        success: false,
        message: '服務資料讀取失敗，請稍後再試。',
      });
    }

    const coverUrl = await getPlatformCoverSignedUrl(data.cover_image_path);
    const { cover_image_path, ...rest } = data;

    return res.json({
      success: true,
      data: { ...rest, cover_url: coverUrl },
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin platform detail failed:');
  }
});

// 更新服務（標題、分類、摘要、內文、排序、主打、上架狀態）
app.patch('/api/admin/platforms/:id', async (req, res) => {
  try {
    await requireAdmin(req);

    const platformId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(platformId) || platformId <= 0) {
      return res.status(400).json({
        success: false,
        message: '服務編號不正確。',
      });
    }

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    const allowedFields = [
      'subtitle', 'title', 'summary', 'content',
      'sort_order', 'is_featured', 'is_published',
    ];
    const body = req.body || {};
    const updatePayload = {};
    for (const key of allowedFields) {
      if (Object.prototype.hasOwnProperty.call(body, key)) {
        if (key === 'sort_order') {
          const v = Number(body[key]);
          if (!Number.isInteger(v) || v < 0) {
            return res.status(400).json({
              success: false,
              message: '排序須為非負整數。',
            });
          }
          updatePayload[key] = v;
        } else if (key === 'is_featured' || key === 'is_published') {
          updatePayload[key] = Boolean(body[key]);
        } else {
          const v = String(body[key] || '').trim();
          if (!v) {
            return res.status(400).json({
              success: false,
              message: `${key} 不可為空。`,
            });
          }
          updatePayload[key] = v;
        }
      }
    }

    if (Object.keys(updatePayload).length === 0) {
      return res.status(400).json({
        success: false,
        message: '沒有可更新的欄位。',
      });
    }

    // 若要設為主打，先把其他主打取消（保證唯一性）
    if (updatePayload.is_featured === true) {
      const { error: unfeatureError } = await supabaseAdmin
        .from('campaign_platforms')
        .update({ is_featured: false })
        .eq('is_featured', true)
        .neq('id', platformId);
      if (unfeatureError) {
        console.error('unfeature others failed:', unfeatureError);
      }
    }

    // 若要改 sort_order，需要與其他筆交換 sort_order（避免 unique 衝突）
    // 用 temp 負值避開 unique index：當前→temp → 佔用者補到舊位 → 當前→新位
    if (Object.prototype.hasOwnProperty.call(updatePayload, 'sort_order')) {
      const { data: target } = await supabaseAdmin
        .from('campaign_platforms')
        .select('id, sort_order')
        .eq('id', platformId)
        .single();
      const oldSort = target && Number(target.sort_order);
      const newSort = Number(updatePayload.sort_order);
      if (Number.isInteger(oldSort) && oldSort !== newSort) {
        const tempVal = -Number(platformId);
        // step1: 當前 → temp
        await supabaseAdmin.from('campaign_platforms').update({ sort_order: tempVal }).eq('id', platformId);
        // step2: 佔用者補到 oldSort
        const { data: occupant } = await supabaseAdmin
          .from('campaign_platforms')
          .select('id, sort_order')
          .eq('sort_order', newSort)
          .neq('id', platformId)
          .maybeSingle();
        if (occupant) {
          await supabaseAdmin.from('campaign_platforms').update({ sort_order: oldSort }).eq('id', occupant.id);
        }
        // step3: 當前(temp) → newSort（這已經是 updatePayload.sort_order，主 update 會做）
      }
    }

    const { data: updated, error: updateError } = await supabaseAdmin
      .from('campaign_platforms')
      .update(updatePayload)
      .eq('id', platformId)
      .select('id, sort_order, subtitle, title, summary, content, icon, theme_color, agree_count, cover_image_path, is_featured, is_published, created_at')
      .single();

    if (updateError || !updated) {
      console.error('admin platform patch failed:', updateError);
      return res.status(500).json({
        success: false,
        message: '服務更新失敗，請稍後再試。',
      });
    }

    const coverUrl = await getPlatformCoverSignedUrl(updated.cover_image_path);
    const { cover_image_path, ...rest } = updated;

    return res.json({
      success: true,
      message: '服務已儲存，里民端重新載入即可看到最新內容。',
      data: { ...rest, cover_url: coverUrl },
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin platform patch failed:');
  }
});

// 取得服務封面 signed upload URL
app.post('/api/admin/platforms/:id/cover-upload-url', async (req, res) => {
  try {
    await requireAdmin(req);

    const platformId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(platformId) || platformId <= 0) {
      return res.status(400).json({
        success: false,
        message: '服務編號不正確。',
      });
    }

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    // 確認服務存在
    const { data: exist } = await supabaseAdmin
      .from('campaign_platforms')
      .select('id, cover_image_path')
      .eq('id', platformId)
      .single();
    if (!exist) {
      return res.status(404).json({
        success: false,
        message: '找不到這筆服務。',
      });
    }

    const fileUuid = generateUuidSafe();
    const storagePath = buildPlatformCoverStoragePath(platformId, fileUuid);
    const { data, error } = await supabaseAdmin.storage
      .from(STORAGE_BUCKET_PLATFORM_COVERS)
      .createSignedUploadUrl(storagePath);

    if (error || !data) {
      console.error('Platform cover signed upload URL failed:', error);
      return res.status(500).json({
        success: false,
        message: '封面上傳金鑰產生失敗，請稍後再試。',
      });
    }

    // 上傳成功後前端會再 PATCH 回寫 storage_path
    return res.json({
      success: true,
      message: '封面上傳金鑰已核發，請在 10 分鐘內完成上傳。',
      data: {
        storage_path: storagePath,
        upload_url: data.signedUrl || data.url,
        upload_token: data.token || null,
        expires_in_seconds: SIGNED_UPLOAD_URL_EXPIRES_IN,
        expected_content_type: 'image/webp',
      },
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin platform cover upload-url failed:');
  }
});

// 回寫服務封面 storage_path（上傳完成後呼叫）
app.patch('/api/admin/platforms/:id/cover', async (req, res) => {
  try {
    await requireAdmin(req);

    const platformId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(platformId) || platformId <= 0) {
      return res.status(400).json({
        success: false,
        message: '服務編號不正確。',
      });
    }

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    const storagePath = req.body && req.body.storage_path;
    if (!storagePath || typeof storagePath !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'storage_path 為必填。',
      });
    }

    // 校驗路徑前綴必須是 {platformId}/
    const expectedPrefix = `${platformId}/`;
    if (!storagePath.startsWith(expectedPrefix) || !storagePath.endsWith('.webp')) {
      return res.status(400).json({
        success: false,
        message: 'storage_path 格式不正確。',
      });
    }

    // 先讀舊封面路徑（若有，之後刪除舊檔）
    const { data: current } = await supabaseAdmin
      .from('campaign_platforms')
      .select('id, cover_image_path')
      .eq('id', platformId)
      .single();
    const oldPath = current && current.cover_image_path;

    const { data: updated, error } = await supabaseAdmin
      .from('campaign_platforms')
      .update({ cover_image_path: storagePath })
      .eq('id', platformId)
      .select('id, cover_image_path')
      .single();

    if (error || !updated) {
      console.error('admin platform cover patch failed:', error);
      return res.status(500).json({
        success: false,
        message: '封面更新失敗，請稍後再試。',
      });
    }

    // 刪除舊封面（若與新路徑不同）
    if (oldPath && oldPath !== storagePath) {
      const { error: removeError } = await supabaseAdmin.storage
        .from(STORAGE_BUCKET_PLATFORM_COVERS)
        .remove([oldPath]);
      if (removeError) {
        console.error('Remove old platform cover failed:', removeError);
      }
    }

    const coverUrl = await getPlatformCoverSignedUrl(updated.cover_image_path);

    return res.json({
      success: true,
      message: '封面已更新。',
      data: {
        id: updated.id,
        cover_image_path: updated.cover_image_path,
        cover_url: coverUrl,
      },
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin platform cover patch failed:');
  }
});

// 交換兩筆服務的 sort_order（避免 unique index 衝突）
// 步驟：A → temp(-A_id) → B 補 A 舊位 → A 補 B 舊位
app.post('/api/admin/platforms/swap-order', async (req, res) => {
  try {
    await requireAdmin(req);

    const { a_id, b_id } = req.body || {};
    if (!Number.isInteger(a_id) || !Number.isInteger(b_id) || a_id === b_id) {
      return res.status(400).json({
        success: false,
        message: 'a_id 與 b_id 必填且不可相同。',
      });
    }

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    const { data: aRow } = await supabaseAdmin
      .from('campaign_platforms')
      .select('id, sort_order')
      .eq('id', a_id)
      .single();
    const { data: bRow } = await supabaseAdmin
      .from('campaign_platforms')
      .select('id, sort_order')
      .eq('id', b_id)
      .single();

    if (!aRow || !bRow) {
      return res.status(404).json({
        success: false,
        message: '找不到其中一筆服務。',
      });
    }

    const aSort = Number(aRow.sort_order);
    const bSort = Number(bRow.sort_order);
    if (aSort === bSort) {
      return res.json({
        success: true,
        message: '兩筆排序相同，無需交換。',
      });
    }

    // 用負 id 作 temp（既有資料 sort_order 都是正整數，不會衝突）
    const tempA = -Number(a_id);
    const step1 = await supabaseAdmin
      .from('campaign_platforms')
      .update({ sort_order: tempA })
      .eq('id', a_id);
    if (step1.error) {
      console.error('swap step1 failed:', step1.error);
      return res.status(500).json({
        success: false,
        message: '排序交換失敗（步驟 1）。',
      });
    }

    const step2 = await supabaseAdmin
      .from('campaign_platforms')
      .update({ sort_order: aSort })
      .eq('id', b_id);
    if (step2.error) {
      console.error('swap step2 failed:', step2.error);
      // 回滾 A 到原位
      await supabaseAdmin.from('campaign_platforms').update({ sort_order: aSort }).eq('id', a_id);
      return res.status(500).json({
        success: false,
        message: '排序交換失敗（步驟 2）。',
      });
    }

    const step3 = await supabaseAdmin
      .from('campaign_platforms')
      .update({ sort_order: bSort })
      .eq('id', a_id);
    if (step3.error) {
      console.error('swap step3 failed:', step3.error);
      return res.status(500).json({
        success: false,
        message: '排序交換失敗（步驟 3）。',
      });
    }

    return res.json({
      success: true,
      message: '排序已交換。',
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin platform swap-order failed:');
  }
});

// 刪除服務封面
app.delete('/api/admin/platforms/:id/cover', async (req, res) => {
  try {
    await requireAdmin(req);

    const platformId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(platformId) || platformId <= 0) {
      return res.status(400).json({
        success: false,
        message: '服務編號不正確。',
      });
    }

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    const { data: current } = await supabaseAdmin
      .from('campaign_platforms')
      .select('id, cover_image_path')
      .eq('id', platformId)
      .single();
    const oldPath = current && current.cover_image_path;

    if (!oldPath) {
      return res.json({
        success: true,
        message: '本筆服務目前沒有封面。',
        data: { id: platformId, cover_image_path: null, cover_url: null },
      });
    }

    const { error: removeError } = await supabaseAdmin.storage
      .from(STORAGE_BUCKET_PLATFORM_COVERS)
      .remove([oldPath]);
    if (removeError) {
      console.error('Remove platform cover failed:', removeError);
    }

    const { error: updateError } = await supabaseAdmin
      .from('campaign_platforms')
      .update({ cover_image_path: null })
      .eq('id', platformId);

    if (updateError) {
      console.error('Clear platform cover path failed:', updateError);
      return res.status(500).json({
        success: false,
        message: '封面路徑清空失敗，請稍後再試。',
      });
    }

    return res.json({
      success: true,
      message: '封面已刪除。',
      data: { id: platformId, cover_image_path: null, cover_url: null },
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin platform cover delete failed:');
  }
});

// ============================================================================
// 活動管理 API（管理員白名單）
//   - 列表/詳情/新增/編輯/刪除
//   - 封面上傳 URL / 回寫 / 刪除
//   - 相簿上傳 URL / 回寫 / 刪除（每場最多 6 張，應用層限制）
//   - 影片只存外連 URL
//   - 通知：notify-rsvp（已報名者）/ notify-wish-pool（許願池里民）
//   - 通知文案後端寫死；未設 LINE token 回明確錯誤；> 500 人第一版拒絕
// ============================================================================

// 取得活動列表（含未上架，含封面 signed URL、rsvp_count）
app.get('/api/admin/events', async (req, res) => {
  try {
    await requireAdmin(req);

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    const { data, error } = await supabaseAdmin
      .from('campaign_events')
      .select('id, title, description, start_at, end_at, location, cover_image_path, video_url, rsvp_count, is_published, created_at')
      .order('start_at', { ascending: true });

    if (error) {
      console.error('admin events list failed:', error);
      return res.status(500).json({
        success: false,
        message: '活動列表讀取失敗，請稍後再試。',
      });
    }

    const decorated = await Promise.all((data || []).map(async (e) => {
      const coverUrl = await getEventCoverSignedUrl(e.cover_image_path);
      const { cover_image_path, ...rest } = e;
      return { ...rest, cover_url: coverUrl };
    }));

    return res.json({
      success: true,
      data: decorated,
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin events list failed:');
  }
});

// 取得單筆活動完整資料（含相簿 signed URL）
app.get('/api/admin/events/:id', async (req, res) => {
  try {
    await requireAdmin(req);

    const eventId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(eventId) || eventId <= 0) {
      return res.status(400).json({
        success: false,
        message: '活動編號不正確。',
      });
    }

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    const { data: eventRow, error: fetchError } = await supabaseAdmin
      .from('campaign_events')
      .select('id, title, description, content, start_at, end_at, location, cover_image_path, video_url, rsvp_count, is_published, created_at')
      .eq('id', eventId)
      .single();

    if (fetchError || !eventRow) {
      const code = fetchError && fetchError.code;
      if (code === 'PGRST116') {
        return res.status(404).json({
          success: false,
          message: '找不到這筆活動。',
        });
      }
      console.error('admin event detail failed:', fetchError);
      return res.status(500).json({
        success: false,
        message: '活動資料讀取失敗，請稍後再試。',
      });
    }

    const { data: albumRows, error: albumError } = await supabaseAdmin
      .from('campaign_event_photos')
      .select('id, storage_path, sort_order, created_at')
      .eq('event_id', eventId)
      .order('sort_order', { ascending: true })
      .order('id', { ascending: true });

    if (albumError) {
      console.error('admin event album fetch failed:', albumError);
    }

    const album = [];
    for (const photo of (albumRows || [])) {
      let signedUrl = null;
      if (photo.storage_path) {
        try {
          const { data, error } = await supabaseAdmin.storage
            .from(STORAGE_BUCKET_EVENT_COVERS)
            .createSignedUrl(photo.storage_path, SIGNED_READ_URL_EXPIRES_IN);
          if (!error && data) {
            signedUrl = data.signedUrl;
          }
        } catch (err) {
          console.error('admin event album signed URL error:', err.message);
        }
      }
      album.push({
        id: photo.id,
        storage_path: photo.storage_path,
        sort_order: photo.sort_order,
        signed_url: signedUrl,
        created_at: photo.created_at,
      });
    }

    // 報名名單（管理端編輯頁顯示用；查詢失敗 rsvps=[]，不影響主流程）
    // 姓名與電話逐欄優先：報平安（未退出）→ 該 user 最近一筆反映 → null
    let rsvps = [];
    try {
      const { data: rsvpRows, error: rsvpError } = await supabaseAdmin
        .from('event_rsvps')
        .select('line_user_id, created_at')
        .eq('event_id', eventId)
        .order('created_at', { ascending: false });
      if (rsvpError) throw rsvpError;

      const userIds = [...new Set((rsvpRows || []).map((row) => row.line_user_id).filter(Boolean))];
      const safetyMap = new Map();
      const feedbackMap = new Map();

      if (userIds.length > 0) {
        const { data: safetyRows, error: safetyError } = await supabaseAdmin
          .from('safety_members')
          .select('line_user_id, display_name, phone')
          .in('line_user_id', userIds)
          .is('left_at', null);
        if (safetyError) throw safetyError;
        for (const row of (safetyRows || [])) {
          safetyMap.set(row.line_user_id, row);
        }

        // 最近一筆反映（created_at 降冪，每人取第一筆）
        const { data: feedbackRows, error: feedbackError } = await supabaseAdmin
          .from('user_feedback')
          .select('line_user_id, user_name, phone, created_at')
          .in('line_user_id', userIds)
          .order('created_at', { ascending: false });
        if (feedbackError) throw feedbackError;
        for (const row of (feedbackRows || [])) {
          if (!feedbackMap.has(row.line_user_id)) feedbackMap.set(row.line_user_id, row);
        }
      }

      // 名稱前頭像：line_friends 的 LINE 頭像（失敗不影響名單）
      const avatarMap = await buildFriendAvatarMap(userIds);

      rsvps = (rsvpRows || []).map((row) => {
        const safety = safetyMap.get(row.line_user_id);
        const feedback = feedbackMap.get(row.line_user_id);
        return {
          line_user_id: row.line_user_id,
          display_name: (safety && safety.display_name) || (feedback && feedback.user_name) || null,
          phone: (safety && safety.phone) || (feedback && feedback.phone) || null,
          avatar: avatarMap.get(row.line_user_id) || null,
          created_at: row.created_at,
        };
      });
    } catch (rsvpErr) {
      console.error('admin event rsvps fetch failed:', rsvpErr);
      rsvps = [];
    }

    const coverUrl = await getEventCoverSignedUrl(eventRow.cover_image_path);
    const { cover_image_path, ...rest } = eventRow;

    return res.json({
      success: true,
      data: { ...rest, cover_url: coverUrl, album, rsvps },
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin event detail failed:');
  }
});

// 新增活動（預設未上架）
app.post('/api/admin/events', async (req, res) => {
  try {
    await requireAdmin(req);

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    const normalized = normalizeEventPayload(req.body || {});
    if (!normalized.success) {
      return res.status(400).json(normalized);
    }

    const insertRow = {
      ...normalized.data,
      is_published: false, // 新增預設未上架
      rsvp_count: 0,
    };

    const { data: inserted, error: insertError } = await supabaseAdmin
      .from('campaign_events')
      .insert([insertRow])
      .select('id, title, start_at, is_published')
      .single();

    if (insertError || !inserted) {
      console.error('admin event insert failed:', insertError);
      return res.status(500).json({
        success: false,
        message: '活動新增失敗，請稍後再試。',
      });
    }

    return res.status(201).json({
      success: true,
      message: '活動已建立，預設為未上架。',
      data: inserted,
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin event insert failed:');
  }
});

// 編輯活動（文案/時間/地點/影片/上架狀態）
app.patch('/api/admin/events/:id', async (req, res) => {
  try {
    await requireAdmin(req);

    const eventId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(eventId) || eventId <= 0) {
      return res.status(400).json({
        success: false,
        message: '活動編號不正確。',
      });
    }

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    const body = req.body || {};
    // 若只帶 end_at 沒帶 start_at，需先取現存 start_at 做前後端一致的時間順序驗證
    let existingStartAt = null;
    const hasEndAt = Object.prototype.hasOwnProperty.call(body, 'end_at');
    const hasStartAt = Object.prototype.hasOwnProperty.call(body, 'start_at');
    if (hasEndAt && !hasStartAt) {
      const { data: existingRow } = await supabaseAdmin
        .from('campaign_events')
        .select('start_at')
        .eq('id', eventId)
        .maybeSingle();
      if (existingRow && existingRow.start_at) {
        existingStartAt = existingRow.start_at;
      }
    }

    let updatePayload;
    try {
      updatePayload = buildEventUpdatePayload(body, existingStartAt);
    } catch (err) {
      const status = err.status || 400;
      return res.status(status).json({
        success: false,
        message: err.message || '欄位格式不正確。',
      });
    }
    if (Object.keys(updatePayload).length === 0) {
      return res.status(400).json({
        success: false,
        message: '沒有可更新的欄位。',
      });
    }

    // 編輯時不得經本端點改動 rsvp_count（由 trigger 維護）
    delete updatePayload.rsvp_count;

    const { data: updated, error: updateError } = await supabaseAdmin
      .from('campaign_events')
      .update(updatePayload)
      .eq('id', eventId)
      .select('id, title, description, content, start_at, end_at, location, cover_image_path, video_url, rsvp_count, is_published, created_at')
      .single();

    if (updateError || !updated) {
      const code = updateError && updateError.code;
      if (code === 'PGRST116') {
        return res.status(404).json({
          success: false,
          message: '找不到這筆活動。',
        });
      }
      console.error('admin event patch failed:', updateError);
      return res.status(500).json({
        success: false,
        message: '活動更新失敗，請稍後再試。',
      });
    }

    const coverUrl = await getEventCoverSignedUrl(updated.cover_image_path);
    const { cover_image_path, ...rest } = updated;

    return res.json({
      success: true,
      message: '活動已儲存。',
      data: { ...rest, cover_url: coverUrl },
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin event patch failed:');
  }
});

// 刪除活動（cascade 相簿 + RSVP）
app.delete('/api/admin/events/:id', async (req, res) => {
  try {
    await requireAdmin(req);

    const eventId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(eventId) || eventId <= 0) {
      return res.status(400).json({
        success: false,
        message: '活動編號不正確。',
      });
    }

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    // 先撈封面與相簿路徑，刪列後清 storage
    const { data: eventRow } = await supabaseAdmin
      .from('campaign_events')
      .select('id, cover_image_path')
      .eq('id', eventId)
      .maybeSingle();

    const { data: albumRows } = await supabaseAdmin
      .from('campaign_event_photos')
      .select('storage_path')
      .eq('event_id', eventId);

    if (!eventRow) {
      return res.status(404).json({
        success: false,
        message: '找不到這筆活動。',
      });
    }

    const { error: deleteError } = await supabaseAdmin
      .from('campaign_events')
      .delete()
      .eq('id', eventId);

    if (deleteError) {
      console.error('admin event delete failed:', deleteError);
      return res.status(500).json({
        success: false,
        message: '活動刪除失敗，請稍後再試。',
      });
    }

    // 清 storage：封面 + 相簿（失敗只記錄，不阻擋）
    const pathsToRemove = [];
    if (eventRow.cover_image_path) pathsToRemove.push(eventRow.cover_image_path);
    for (const p of (albumRows || [])) {
      if (p.storage_path) pathsToRemove.push(p.storage_path);
    }
    if (pathsToRemove.length > 0) {
      const { error: removeError } = await supabaseAdmin.storage
        .from(STORAGE_BUCKET_EVENT_COVERS)
        .remove(pathsToRemove);
      if (removeError) {
        console.error('Remove event storage files failed:', removeError);
      }
    }

    return res.json({
      success: true,
      message: '活動已刪除。',
      data: { id: eventId },
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin event delete failed:');
  }
});

// ============================================================================
// 公布欄（bulletin_posts）：里民展示用公告；不上架或已過期里民端不顯示
// 選前不進底部四格，?tab=bulletin 直開；分類固定五值
// ============================================================================

const BULLETIN_CATEGORIES = ['緊急', '垃圾回收', '里務', '補助申請', '其他'];

// 新增公告 payload 正規化（title、category、content 必填；expires_at 選填 = 永不過期）
function normalizeBulletinPayload(body = {}) {
  const title = String(body.title || '').trim();
  const category = String(body.category || '').trim();
  const summary = String(body.summary || '').trim();
  const content = String(body.content || '').trim();
  const expiresRaw = String(body.expires_at || '').trim();

  if (!title) {
    return { success: false, message: '請填寫公告標題。' };
  }
  if (title.length > 100) {
    return { success: false, message: '公告標題過長，請精簡至 100 字內。' };
  }
  if (!BULLETIN_CATEGORIES.includes(category)) {
    return { success: false, message: '請選擇正確的公告分類。' };
  }
  if (!content) {
    return { success: false, message: '請填寫公告內容。' };
  }
  if (content.length > 5000) {
    return { success: false, message: '公告內容過長，請精簡至 5000 字內。' };
  }
  if (summary.length > 300) {
    return { success: false, message: '摘要過長，請精簡至 300 字內。' };
  }

  const data = {
    title,
    category,
    content,
    is_pinned: body.is_pinned === true,
    is_published: body.is_published === true,
  };
  if (summary) data.summary = summary;
  if (expiresRaw) {
    if (Number.isNaN(parseEventDateTime(expiresRaw).getTime())) {
      return { success: false, message: '到期時間格式不正確。' };
    }
    data.expires_at = parseEventDateTime(expiresRaw).toISOString();
  }

  return { success: true, data };
}

// 編輯公告 payload（選擇性欄位都允許；expires_at 空字串 = 清空到期日）
function buildBulletinUpdatePayload(body = {}) {
  const payload = {};

  if (Object.prototype.hasOwnProperty.call(body, 'title')) {
    const title = String(body.title || '').trim();
    if (!title) {
      throw Object.assign(new Error('公告標題不可為空。'), { status: 400 });
    }
    if (title.length > 100) {
      throw Object.assign(new Error('公告標題過長，請精簡至 100 字內。'), { status: 400 });
    }
    payload.title = title;
  }

  if (Object.prototype.hasOwnProperty.call(body, 'category')) {
    const category = String(body.category || '').trim();
    if (!BULLETIN_CATEGORIES.includes(category)) {
      throw Object.assign(new Error('請選擇正確的公告分類。'), { status: 400 });
    }
    payload.category = category;
  }

  if (Object.prototype.hasOwnProperty.call(body, 'summary')) {
    const summary = String(body.summary || '').trim();
    if (summary.length > 300) {
      throw Object.assign(new Error('摘要過長，請精簡至 300 字內。'), { status: 400 });
    }
    payload.summary = summary || null;
  }

  if (Object.prototype.hasOwnProperty.call(body, 'content')) {
    const content = String(body.content || '').trim();
    if (!content) {
      throw Object.assign(new Error('公告內容不可為空。'), { status: 400 });
    }
    if (content.length > 5000) {
      throw Object.assign(new Error('公告內容過長，請精簡至 5000 字內。'), { status: 400 });
    }
    payload.content = content;
  }

  if (Object.prototype.hasOwnProperty.call(body, 'is_pinned')) {
    payload.is_pinned = body.is_pinned === true;
  }

  if (Object.prototype.hasOwnProperty.call(body, 'is_published')) {
    payload.is_published = body.is_published === true;
  }

  if (Object.prototype.hasOwnProperty.call(body, 'expires_at')) {
    const expiresRaw = String(body.expires_at || '').trim();
    if (expiresRaw) {
      if (Number.isNaN(parseEventDateTime(expiresRaw).getTime())) {
        throw Object.assign(new Error('到期時間格式不正確。'), { status: 400 });
      }
      payload.expires_at = parseEventDateTime(expiresRaw).toISOString();
    } else {
      payload.expires_at = null;
    }
  }

  return payload;
}

// 里民端：公布欄列表（僅上架且未過期；置頂在前、建立時間新到舊）
app.get('/api/bulletin', async (req, res) => {
  try {
    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    const { data: rows, error } = await supabaseAdmin
      .from('bulletin_posts')
      .select('id, title, category, summary, content, is_pinned, expires_at, created_at')
      .eq('is_published', true)
      .or(`expires_at.is.null,expires_at.gte.${new Date().toISOString()}`)
      .order('is_pinned', { ascending: false })
      .order('created_at', { ascending: false });

    if (error) {
      console.error('bulletin list failed:', error);
      return res.status(500).json({
        success: false,
        message: '公告載入失敗，請稍後再試。',
      });
    }

    return res.json({ success: true, items: rows || [] });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'bulletin list failed:');
  }
});

// 管理端：公布欄完整列表（含未上架、已過期）
app.get('/api/admin/bulletin', async (req, res) => {
  try {
    await requireAdmin(req);

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    const { data: rows, error } = await supabaseAdmin
      .from('bulletin_posts')
      .select('id, title, category, summary, content, is_pinned, is_published, expires_at, created_at')
      .order('is_pinned', { ascending: false })
      .order('created_at', { ascending: false });

    if (error) {
      console.error('admin bulletin list failed:', error);
      return res.status(500).json({
        success: false,
        message: '公告載入失敗，請稍後再試。',
      });
    }

    return res.json({ success: true, items: rows || [] });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin bulletin list failed:');
  }
});

// 管理端：新增公告（新增即上架時發管理員通知：紅點 + 即時 Email）
app.post('/api/admin/bulletin', async (req, res) => {
  try {
    await requireAdmin(req);

    const normalized = normalizeBulletinPayload(req.body || {});
    if (!normalized.success) {
      return res.status(400).json({
        success: false,
        message: normalized.message,
      });
    }

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    const { data: row, error } = await supabaseAdmin
      .from('bulletin_posts')
      .insert(normalized.data)
      .select('*')
      .single();

    if (error) {
      console.error('admin bulletin create failed:', error);
      return res.status(500).json({
        success: false,
        message: '公告建立失敗，請稍後再試。',
      });
    }

    // 管理員通知（fire-and-forget，失敗不擋操作）
    if (row && row.is_published) {
      insertAdminNotification('bulletin_new', '公布欄新公告', row.title, 'bulletin_posts', row.id);
    }

    return res.status(201).json({
      success: true,
      message: '公告已建立。',
      item: row,
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin bulletin create failed:');
  }
});

// 管理端：編輯公告（未上架 → 上架轉換時發管理員通知）
app.patch('/api/admin/bulletin/:id', async (req, res) => {
  try {
    await requireAdmin(req);

    const bulletinId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(bulletinId) || bulletinId <= 0) {
      return res.status(400).json({
        success: false,
        message: '公告編號不正確。',
      });
    }

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    const { data: existing } = await supabaseAdmin
      .from('bulletin_posts')
      .select('id, is_published')
      .eq('id', bulletinId)
      .maybeSingle();

    if (!existing) {
      return res.status(404).json({
        success: false,
        message: '找不到這則公告。',
      });
    }

    let payload;
    try {
      payload = buildBulletinUpdatePayload(req.body || {});
    } catch (err) {
      return res.status(err.status || 400).json({
        success: false,
        message: err.message || '資料格式不正確。',
      });
    }

    if (Object.keys(payload).length === 0) {
      return res.status(400).json({
        success: false,
        message: '沒有要更新的欄位。',
      });
    }

    const { data: row, error } = await supabaseAdmin
      .from('bulletin_posts')
      .update(payload)
      .eq('id', bulletinId)
      .select('*')
      .single();

    if (error) {
      console.error('admin bulletin update failed:', error);
      return res.status(500).json({
        success: false,
        message: '公告更新失敗，請稍後再試。',
      });
    }

    // 管理員通知（fire-and-forget）：本來未上架、這次轉為上架
    if (row && row.is_published && existing.is_published !== true) {
      insertAdminNotification('bulletin_new', '公布欄新公告', row.title, 'bulletin_posts', row.id);
    }

    return res.json({
      success: true,
      message: '公告已更新。',
      item: row,
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin bulletin update failed:');
  }
});

// 管理端：刪除公告
app.delete('/api/admin/bulletin/:id', async (req, res) => {
  try {
    await requireAdmin(req);

    const bulletinId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(bulletinId) || bulletinId <= 0) {
      return res.status(400).json({
        success: false,
        message: '公告編號不正確。',
      });
    }

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    const { data: existing } = await supabaseAdmin
      .from('bulletin_posts')
      .select('id')
      .eq('id', bulletinId)
      .maybeSingle();

    if (!existing) {
      return res.status(404).json({
        success: false,
        message: '找不到這則公告。',
      });
    }

    const { error } = await supabaseAdmin
      .from('bulletin_posts')
      .delete()
      .eq('id', bulletinId);

    if (error) {
      console.error('admin bulletin delete failed:', error);
      return res.status(500).json({
        success: false,
        message: '公告刪除失敗，請稍後再試。',
      });
    }

    return res.json({
      success: true,
      message: '公告已刪除。',
      data: { id: bulletinId },
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin bulletin delete failed:');
  }
});

// ============================================================================
// 圖文選單動態回覆（rich_menu_contents）：管理端 CRUD
//   type 正規化為小寫（圖文選單 Postback Data 的 type 兩邊要對得上）
//   內容上限 2000 字（LINE 文字訊息上限）
// ============================================================================

const RICH_CONTENT_TYPE_MAX = 50;
const RICH_CONTENT_TITLE_MAX = 100;
const RICH_CONTENT_CONTENT_MAX = 2000;

// 正規化 type：去空白、轉小寫
function normalizeRichContentType(value) {
  return String(value || '').trim().toLowerCase();
}

// POST 用：整包驗證
function normalizeRichContentPayload(body) {
  const type = normalizeRichContentType(body.type);
  const content = String(body.content || '').trim();
  if (!type) {
    return { success: false, message: '請填寫類型代碼（例如 garbage）。' };
  }
  if (type.length > RICH_CONTENT_TYPE_MAX) {
    return { success: false, message: `類型代碼限 ${RICH_CONTENT_TYPE_MAX} 字以內。` };
  }
  if (!content) {
    return { success: false, message: '請填寫回覆內容。' };
  }
  if (content.length > RICH_CONTENT_CONTENT_MAX) {
    return { success: false, message: `回覆內容限 ${RICH_CONTENT_CONTENT_MAX} 字以內。` };
  }
  const title = String(body.title || '').trim() || null;
  if (title && title.length > RICH_CONTENT_TITLE_MAX) {
    return { success: false, message: `標題限 ${RICH_CONTENT_TITLE_MAX} 字以內。` };
  }
  return {
    success: true,
    data: {
      type,
      title,
      content,
      is_active: body.is_active === false ? false : true,
    },
  };
}

// PATCH 用：部分更新（有帶的欄位才驗證；更新一律 bump updated_at）
function buildRichContentUpdatePayload(body) {
  const payload = {};
  if (body.type !== undefined) {
    const type = normalizeRichContentType(body.type);
    if (!type) {
      throw Object.assign(new Error('類型代碼不可空白。'), { status: 400 });
    }
    if (type.length > RICH_CONTENT_TYPE_MAX) {
      throw Object.assign(new Error(`類型代碼限 ${RICH_CONTENT_TYPE_MAX} 字以內。`), { status: 400 });
    }
    payload.type = type;
  }
  if (body.title !== undefined) {
    const title = String(body.title || '').trim() || null;
    if (title && title.length > RICH_CONTENT_TITLE_MAX) {
      throw Object.assign(new Error(`標題限 ${RICH_CONTENT_TITLE_MAX} 字以內。`), { status: 400 });
    }
    payload.title = title;
  }
  if (body.content !== undefined) {
    const content = String(body.content || '').trim();
    if (!content) {
      throw Object.assign(new Error('回覆內容不可空白。'), { status: 400 });
    }
    if (content.length > RICH_CONTENT_CONTENT_MAX) {
      throw Object.assign(new Error(`回覆內容限 ${RICH_CONTENT_CONTENT_MAX} 字以內。`), { status: 400 });
    }
    payload.content = content;
  }
  if (body.is_active !== undefined) {
    payload.is_active = body.is_active === true;
  }
  return payload;
}

// 管理端：動態回覆全列表（含停用；同 type 最新在前）
app.get('/api/admin/rich-contents', async (req, res) => {
  try {
    await requireAdmin(req);

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    const { data: rows, error } = await supabaseAdmin
      .from('rich_menu_contents')
      .select('id, type, title, content, is_active, updated_at, created_at')
      .order('type', { ascending: true })
      .order('updated_at', { ascending: false });

    if (error) {
      console.error('admin rich contents list failed:', error);
      return res.status(500).json({
        success: false,
        message: '動態回覆載入失敗，請稍後再試。',
      });
    }

    return res.json({ success: true, items: rows || [] });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin rich contents list failed:');
  }
});

// 管理端：新增動態回覆
app.post('/api/admin/rich-contents', async (req, res) => {
  try {
    await requireAdmin(req);

    const normalized = normalizeRichContentPayload(req.body || {});
    if (!normalized.success) {
      return res.status(400).json({
        success: false,
        message: normalized.message,
      });
    }

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    const { data: row, error } = await supabaseAdmin
      .from('rich_menu_contents')
      .insert(normalized.data)
      .select('*')
      .single();

    if (error) {
      console.error('admin rich contents create failed:', error);
      return res.status(500).json({
        success: false,
        message: '動態回覆建立失敗，請稍後再試。',
      });
    }

    return res.status(201).json({
      success: true,
      message: '動態回覆已建立。',
      item: row,
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin rich contents create failed:');
  }
});

// 管理端：編輯動態回覆（更新一律 bump updated_at，作為取最新的依據）
app.patch('/api/admin/rich-contents/:id', async (req, res) => {
  try {
    await requireAdmin(req);

    const richId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(richId) || richId <= 0) {
      return res.status(400).json({
        success: false,
        message: '動態回覆編號不正確。',
      });
    }

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    const { data: existing } = await supabaseAdmin
      .from('rich_menu_contents')
      .select('id')
      .eq('id', richId)
      .maybeSingle();

    if (!existing) {
      return res.status(404).json({
        success: false,
        message: '找不到這筆動態回覆。',
      });
    }

    let payload;
    try {
      payload = buildRichContentUpdatePayload(req.body || {});
    } catch (err) {
      return res.status(err.status || 400).json({
        success: false,
        message: err.message || '資料格式不正確。',
      });
    }

    if (Object.keys(payload).length === 0) {
      return res.status(400).json({
        success: false,
        message: '沒有要更新的欄位。',
      });
    }

    const { data: row, error } = await supabaseAdmin
      .from('rich_menu_contents')
      .update({ ...payload, updated_at: new Date().toISOString() })
      .eq('id', richId)
      .select('*')
      .single();

    if (error) {
      console.error('admin rich contents update failed:', error);
      return res.status(500).json({
        success: false,
        message: '動態回覆更新失敗，請稍後再試。',
      });
    }

    return res.json({
      success: true,
      message: '動態回覆已更新。',
      item: row,
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin rich contents update failed:');
  }
});

// 管理端：刪除動態回覆
app.delete('/api/admin/rich-contents/:id', async (req, res) => {
  try {
    await requireAdmin(req);

    const richId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(richId) || richId <= 0) {
      return res.status(400).json({
        success: false,
        message: '動態回覆編號不正確。',
      });
    }

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    const { data: existing } = await supabaseAdmin
      .from('rich_menu_contents')
      .select('id')
      .eq('id', richId)
      .maybeSingle();

    if (!existing) {
      return res.status(404).json({
        success: false,
        message: '找不到這筆動態回覆。',
      });
    }

    const { error } = await supabaseAdmin
      .from('rich_menu_contents')
      .delete()
      .eq('id', richId);

    if (error) {
      console.error('admin rich contents delete failed:', error);
      return res.status(500).json({
        success: false,
        message: '動態回覆刪除失敗，請稍後再試。',
      });
    }

    return res.json({
      success: true,
      message: '動態回覆已刪除。',
      data: { id: richId },
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin rich contents delete failed:');
  }
});

// ============================================================================
// 垃圾車時間管理（garbage_routes / garbage_stops / garbage_special_dates）
//   路段 CRUD＋上移/下移排序（含路線代碼/回收日/休運日）、清運點 CRUD＋排序、特殊日期 CRUD
// ============================================================================

const GARBAGE_NAME_MAX_LENGTH = 50;
const GARBAGE_TEXT_MAX_LENGTH = 100; // time_text / location_text / alias
const GARBAGE_NOTE_MAX_LENGTH = 200;
const GARBAGE_CODE_MAX_LENGTH = 20; // 路線代碼（'34-1'）
const GARBAGE_ROUTE_ALIAS_MAX_LENGTH = 50; // 路線別名（里民端按鈕顯示）
const GARBAGE_STOP_NAME_MAX_LENGTH = 100;
const GARBAGE_DAY_LABELS = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];
const GARBAGE_STOP_SELECT =
  'id, route_id, stop_code, name, alias, longitude, latitude, arrival_time, is_zhengsha, sort_order, is_active, created_at, updated_at';

function isValidGarbageDateStr(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

// 正規化星期陣列（0-6、去重、排序）；回 null 表示格式不正確
function normalizeGarbageDayArray(value) {
  if (!Array.isArray(value)) return null;
  const set = new Set();
  for (const item of value) {
    const day = Number(item);
    if (!Number.isInteger(day) || day < 0 || day > 6) return null;
    set.add(day);
  }
  return [...set].sort((a, b) => a - b);
}

// 清運點欄位驗證（新增/編輯共用；未傳的欄位不動）；回 { payload } 或 { error }
function buildGarbageStopPayload(body) {
  const payload = {};
  if (body.name !== undefined) {
    const name = String(body.name || '').trim();
    if (!name) return { error: '請輸入清運點名稱。' };
    if (name.length > GARBAGE_STOP_NAME_MAX_LENGTH) {
      return { error: `清運點名稱請控制在 ${GARBAGE_STOP_NAME_MAX_LENGTH} 字以內。` };
    }
    payload.name = name;
  }
  if (body.alias !== undefined) {
    const alias = String(body.alias || '').trim();
    if (alias.length > GARBAGE_TEXT_MAX_LENGTH) {
      return { error: `別名請控制在 ${GARBAGE_TEXT_MAX_LENGTH} 字以內。` };
    }
    payload.alias = alias || null;
  }
  if (body.stop_code !== undefined) {
    if (body.stop_code === null || body.stop_code === '') {
      payload.stop_code = null;
    } else {
      const stopCode = Number(body.stop_code);
      if (!Number.isInteger(stopCode) || stopCode <= 0) return { error: '清運點編號必須是正整數。' };
      payload.stop_code = stopCode;
    }
  }
  if (body.longitude !== undefined) {
    if (body.longitude === null || body.longitude === '') {
      payload.longitude = null;
    } else {
      const longitude = Number(body.longitude);
      if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) return { error: '經度格式不正確。' };
      payload.longitude = longitude;
    }
  }
  if (body.latitude !== undefined) {
    if (body.latitude === null || body.latitude === '') {
      payload.latitude = null;
    } else {
      const latitude = Number(body.latitude);
      if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) return { error: '緯度格式不正確。' };
      payload.latitude = latitude;
    }
  }
  if (body.arrival_time !== undefined) {
    const arrivalTime = String(body.arrival_time || '').trim();
    if (arrivalTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(arrivalTime)) {
      return { error: '預估到達時間請用 HH:MM 格式（例如 18:49）。' };
    }
    payload.arrival_time = arrivalTime || null;
  }
  if (body.is_zhengsha !== undefined) payload.is_zhengsha = body.is_zhengsha === true;
  if (body.is_active !== undefined) payload.is_active = body.is_active === true;
  return { payload };
}

// 管理端：路段列表
app.get('/api/admin/garbage/routes', async (req, res) => {
  try {
    await requireAdmin(req);
    if (!supabaseAdmin) {
      return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未設定。' });
    }
    const { data: rows, error } = await supabaseAdmin
      .from('garbage_routes')
      .select('id, name, code, alias, sort_order, is_active, recycling_days, off_days, created_at, updated_at')
      .order('sort_order', { ascending: true })
      .order('id', { ascending: true });
    if (error) {
      console.error('admin garbage routes list failed:', error);
      return res.status(500).json({ success: false, message: '路段載入失敗，請稍後再試。' });
    }
    return res.json({ success: true, items: rows || [] });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin garbage routes list failed:');
  }
});

// 管理端：新增路段（sort_order 自動排最後）
app.post('/api/admin/garbage/routes', async (req, res) => {
  try {
    await requireAdmin(req);
    const name = String((req.body || {}).name || '').trim();
    if (!name) {
      return res.status(400).json({ success: false, message: '請輸入路段名稱。' });
    }
    if (name.length > GARBAGE_NAME_MAX_LENGTH) {
      return res.status(400).json({ success: false, message: `路段名稱請控制在 ${GARBAGE_NAME_MAX_LENGTH} 字以內。` });
    }
    const code = String((req.body || {}).code || '').trim();
    if (code.length > GARBAGE_CODE_MAX_LENGTH) {
      return res.status(400).json({ success: false, message: `路線代碼請控制在 ${GARBAGE_CODE_MAX_LENGTH} 字以內。` });
    }
    const alias = String((req.body || {}).alias || '').trim();
    if (alias.length > GARBAGE_ROUTE_ALIAS_MAX_LENGTH) {
      return res.status(400).json({ success: false, message: `路線別名請控制在 ${GARBAGE_ROUTE_ALIAS_MAX_LENGTH} 字以內。` });
    }
    const recyclingDays = normalizeGarbageDayArray((req.body || {}).recycling_days ?? []);
    if (!recyclingDays) {
      return res.status(400).json({ success: false, message: '回收日格式不正確（需為 0-6 的陣列）。' });
    }
    const offDays = normalizeGarbageDayArray((req.body || {}).off_days ?? [0, 3]);
    if (!offDays) {
      return res.status(400).json({ success: false, message: '休運日格式不正確（需為 0-6 的陣列）。' });
    }
    const isActive = (req.body || {}).is_active !== false;
    if (!supabaseAdmin) {
      return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未設定。' });
    }

    const { data: lastRow } = await supabaseAdmin
      .from('garbage_routes')
      .select('sort_order')
      .order('sort_order', { ascending: false })
      .limit(1)
      .maybeSingle();
    const nextOrder = lastRow && Number.isInteger(lastRow.sort_order) ? lastRow.sort_order + 1 : 0;

    const { data: row, error } = await supabaseAdmin
      .from('garbage_routes')
      .insert({
        name,
        code: code || null,
        alias: alias || null,
        sort_order: nextOrder,
        is_active: isActive,
        recycling_days: recyclingDays,
        off_days: offDays,
      })
      .select('id, name, code, alias, sort_order, is_active, recycling_days, off_days, created_at, updated_at')
      .single();
    if (error) {
      console.error('admin garbage routes create failed:', error);
      return res.status(500).json({ success: false, message: '路段建立失敗，請稍後再試。' });
    }
    return res.status(201).json({ success: true, message: '路段已建立。', item: row });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin garbage routes create failed:');
  }
});

// 管理端：編輯路段（名稱／啟用停用；一律 bump updated_at）
app.patch('/api/admin/garbage/routes/:id', async (req, res) => {
  try {
    await requireAdmin(req);
    const routeId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(routeId) || routeId <= 0) {
      return res.status(400).json({ success: false, message: '路段編號不正確。' });
    }

    const payload = {};
    const body = req.body || {};
    if (body.name !== undefined) {
      const name = String(body.name || '').trim();
      if (!name) return res.status(400).json({ success: false, message: '路段名稱不可空白。' });
      if (name.length > GARBAGE_NAME_MAX_LENGTH) {
        return res.status(400).json({ success: false, message: `路段名稱請控制在 ${GARBAGE_NAME_MAX_LENGTH} 字以內。` });
      }
      payload.name = name;
    }
    if (body.code !== undefined) {
      const code = String(body.code || '').trim();
      if (code.length > GARBAGE_CODE_MAX_LENGTH) {
        return res.status(400).json({ success: false, message: `路線代碼請控制在 ${GARBAGE_CODE_MAX_LENGTH} 字以內。` });
      }
      payload.code = code || null;
    }
    if (body.alias !== undefined) {
      const alias = String(body.alias || '').trim();
      if (alias.length > GARBAGE_ROUTE_ALIAS_MAX_LENGTH) {
        return res.status(400).json({ success: false, message: `路線別名請控制在 ${GARBAGE_ROUTE_ALIAS_MAX_LENGTH} 字以內。` });
      }
      payload.alias = alias || null;
    }
    if (body.recycling_days !== undefined) {
      const days = normalizeGarbageDayArray(body.recycling_days);
      if (!days) return res.status(400).json({ success: false, message: '回收日格式不正確（需為 0-6 的陣列）。' });
      payload.recycling_days = days;
    }
    if (body.off_days !== undefined) {
      const days = normalizeGarbageDayArray(body.off_days);
      if (!days) return res.status(400).json({ success: false, message: '休運日格式不正確（需為 0-6 的陣列）。' });
      payload.off_days = days;
    }
    if (body.is_active !== undefined) payload.is_active = body.is_active === true;
    if (Object.keys(payload).length === 0) {
      return res.status(400).json({ success: false, message: '沒有可更新的欄位。' });
    }
    if (!supabaseAdmin) {
      return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未設定。' });
    }

    const { data: row, error } = await supabaseAdmin
      .from('garbage_routes')
      .update({ ...payload, updated_at: new Date().toISOString() })
      .eq('id', routeId)
      .select('id, name, code, alias, sort_order, is_active, recycling_days, off_days, created_at, updated_at')
      .single();
    if (error || !row) {
      if (!row) return res.status(404).json({ success: false, message: '找不到這個路段。' });
      console.error('admin garbage routes update failed:', error);
      return res.status(500).json({ success: false, message: '路段更新失敗，請稍後再試。' });
    }
    return res.json({ success: true, message: '路段已更新。', item: row });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin garbage routes update failed:');
  }
});

// 管理端：路段上移/下移（與相鄰路段交換 sort_order，並順手把序號歸零重整）
app.post('/api/admin/garbage/routes/:id/move', async (req, res) => {
  try {
    await requireAdmin(req);
    const routeId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(routeId) || routeId <= 0) {
      return res.status(400).json({ success: false, message: '路段編號不正確。' });
    }
    const direction = String((req.body || {}).direction || '');
    if (direction !== 'up' && direction !== 'down') {
      return res.status(400).json({ success: false, message: '方向必須是 up 或 down。' });
    }
    if (!supabaseAdmin) {
      return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未設定。' });
    }

    const { data: routes, error } = await supabaseAdmin
      .from('garbage_routes')
      .select('id, sort_order')
      .order('sort_order', { ascending: true })
      .order('id', { ascending: true });
    if (error) {
      console.error('admin garbage routes move failed:', error);
      return res.status(500).json({ success: false, message: '路段排序失敗，請稍後再試。' });
    }

    const index = (routes || []).findIndex((r) => Number(r.id) === routeId);
    if (index < 0) return res.status(404).json({ success: false, message: '找不到這個路段。' });
    const target = direction === 'up' ? index - 1 : index + 1;
    if (target < 0 || target >= routes.length) {
      return res.status(400).json({ success: false, message: direction === 'up' ? '路段已在最上方。' : '路段已在最下方。' });
    }

    // 交換位置後，把 sort_order 重整為 0..n-1（只更新有變動的列）
    const ordered = [...routes];
    [ordered[index], ordered[target]] = [ordered[target], ordered[index]];
    for (let i = 0; i < ordered.length; i += 1) {
      if (Number(ordered[i].sort_order) !== i) {
        const { error: updateError } = await supabaseAdmin
          .from('garbage_routes')
          .update({ sort_order: i, updated_at: new Date().toISOString() })
          .eq('id', ordered[i].id);
        if (updateError) console.error('admin garbage routes move update failed:', updateError);
      }
    }

    const { data: rows } = await supabaseAdmin
      .from('garbage_routes')
      .select('id, name, code, alias, sort_order, is_active, recycling_days, off_days, created_at, updated_at')
      .order('sort_order', { ascending: true })
      .order('id', { ascending: true });
    return res.json({ success: true, message: '路段順序已更新。', items: rows || [] });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin garbage routes move failed:');
  }
});

// 管理端：刪除路段（連同固定時間表與特殊日期，on delete cascade）
app.delete('/api/admin/garbage/routes/:id', async (req, res) => {
  try {
    await requireAdmin(req);
    const routeId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(routeId) || routeId <= 0) {
      return res.status(400).json({ success: false, message: '路段編號不正確。' });
    }
    if (!supabaseAdmin) {
      return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未設定。' });
    }
    const { data: existing } = await supabaseAdmin
      .from('garbage_routes')
      .select('id')
      .eq('id', routeId)
      .maybeSingle();
    if (!existing) return res.status(404).json({ success: false, message: '找不到這個路段。' });

    const { error } = await supabaseAdmin.from('garbage_routes').delete().eq('id', routeId);
    if (error) {
      console.error('admin garbage routes delete failed:', error);
      return res.status(500).json({ success: false, message: '路段刪除失敗，請稍後再試。' });
    }
    return res.json({ success: true, message: '路段已刪除（含清運點與特殊日期）。', data: { id: routeId } });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin garbage routes delete failed:');
  }
});

// 管理端：路段的清運點列表（依 sort_order；含非正砂里點）
app.get('/api/admin/garbage/routes/:id/stops', async (req, res) => {
  try {
    await requireAdmin(req);
    const routeId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(routeId) || routeId <= 0) {
      return res.status(400).json({ success: false, message: '路段編號不正確。' });
    }
    if (!supabaseAdmin) {
      return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未設定。' });
    }
    const { data: rows, error } = await supabaseAdmin
      .from('garbage_stops')
      .select(GARBAGE_STOP_SELECT)
      .eq('route_id', routeId)
      .order('sort_order', { ascending: true })
      .order('id', { ascending: true });
    if (error) {
      console.error('admin garbage stops list failed:', error);
      return res.status(500).json({ success: false, message: '清運點載入失敗，請稍後再試。' });
    }
    return res.json({ success: true, items: rows || [] });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin garbage stops list failed:');
  }
});

// 管理端：新增清運點（sort_order 自動排最後）
app.post('/api/admin/garbage/routes/:id/stops', async (req, res) => {
  try {
    await requireAdmin(req);
    const routeId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(routeId) || routeId <= 0) {
      return res.status(400).json({ success: false, message: '路段編號不正確。' });
    }
    const { payload, error: validationError } = buildGarbageStopPayload(req.body || {});
    if (validationError) {
      return res.status(400).json({ success: false, message: validationError });
    }
    if (payload.name === undefined) {
      return res.status(400).json({ success: false, message: '請輸入清運點名稱。' });
    }
    if (payload.is_zhengsha === undefined) payload.is_zhengsha = false;
    if (payload.is_active === undefined) payload.is_active = true;
    if (!supabaseAdmin) {
      return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未設定。' });
    }
    const { data: routeRow } = await supabaseAdmin
      .from('garbage_routes')
      .select('id')
      .eq('id', routeId)
      .maybeSingle();
    if (!routeRow) return res.status(404).json({ success: false, message: '找不到這個路段。' });

    const { data: lastRow } = await supabaseAdmin
      .from('garbage_stops')
      .select('sort_order')
      .eq('route_id', routeId)
      .order('sort_order', { ascending: false })
      .limit(1)
      .maybeSingle();
    const nextOrder = lastRow && Number.isInteger(lastRow.sort_order) ? lastRow.sort_order + 1 : 0;

    const { data: row, error } = await supabaseAdmin
      .from('garbage_stops')
      .insert({ ...payload, route_id: routeId, sort_order: nextOrder })
      .select(GARBAGE_STOP_SELECT)
      .single();
    if (error) {
      if (error.code === '23505') {
        return res.status(409).json({ success: false, message: '這個編號的清運點已存在。' });
      }
      console.error('admin garbage stops create failed:', error);
      return res.status(500).json({ success: false, message: '清運點建立失敗，請稍後再試。' });
    }
    return res.status(201).json({ success: true, message: '清運點已建立。', item: row });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin garbage stops create failed:');
  }
});

// 管理端：編輯清運點（部分更新；一律 bump updated_at）
app.patch('/api/admin/garbage/stops/:id', async (req, res) => {
  try {
    await requireAdmin(req);
    const stopId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(stopId) || stopId <= 0) {
      return res.status(400).json({ success: false, message: '清運點編號不正確。' });
    }
    const { payload, error: validationError } = buildGarbageStopPayload(req.body || {});
    if (validationError) {
      return res.status(400).json({ success: false, message: validationError });
    }
    if (Object.keys(payload).length === 0) {
      return res.status(400).json({ success: false, message: '沒有可更新的欄位。' });
    }
    if (!supabaseAdmin) {
      return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未設定。' });
    }
    const { data: row, error } = await supabaseAdmin
      .from('garbage_stops')
      .update({ ...payload, updated_at: new Date().toISOString() })
      .eq('id', stopId)
      .select(GARBAGE_STOP_SELECT)
      .single();
    if (error || !row) {
      if (error && error.code === '23505') {
        return res.status(409).json({ success: false, message: '這個編號的清運點已存在。' });
      }
      if (!row) return res.status(404).json({ success: false, message: '找不到這個清運點。' });
      console.error('admin garbage stops update failed:', error);
      return res.status(500).json({ success: false, message: '清運點更新失敗，請稍後再試。' });
    }
    return res.json({ success: true, message: '清運點已更新。', item: row });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin garbage stops update failed:');
  }
});

// 管理端：刪除清運點
app.delete('/api/admin/garbage/stops/:id', async (req, res) => {
  try {
    await requireAdmin(req);
    const stopId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(stopId) || stopId <= 0) {
      return res.status(400).json({ success: false, message: '清運點編號不正確。' });
    }
    if (!supabaseAdmin) {
      return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未設定。' });
    }
    const { data: existing } = await supabaseAdmin
      .from('garbage_stops')
      .select('id')
      .eq('id', stopId)
      .maybeSingle();
    if (!existing) return res.status(404).json({ success: false, message: '找不到這個清運點。' });

    const { error } = await supabaseAdmin.from('garbage_stops').delete().eq('id', stopId);
    if (error) {
      console.error('admin garbage stops delete failed:', error);
      return res.status(500).json({ success: false, message: '清運點刪除失敗，請稍後再試。' });
    }
    return res.json({ success: true, message: '清運點已刪除。', data: { id: stopId } });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin garbage stops delete failed:');
  }
});

// 管理端：清運點上移/下移（路段內交換 sort_order，重整為 0..n-1）
app.post('/api/admin/garbage/stops/:id/move', async (req, res) => {
  try {
    await requireAdmin(req);
    const stopId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(stopId) || stopId <= 0) {
      return res.status(400).json({ success: false, message: '清運點編號不正確。' });
    }
    const direction = String((req.body || {}).direction || '');
    if (direction !== 'up' && direction !== 'down') {
      return res.status(400).json({ success: false, message: '方向必須是 up 或 down。' });
    }
    if (!supabaseAdmin) {
      return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未設定。' });
    }
    const { data: stopRow } = await supabaseAdmin
      .from('garbage_stops')
      .select('id, route_id')
      .eq('id', stopId)
      .maybeSingle();
    if (!stopRow) return res.status(404).json({ success: false, message: '找不到這個清運點。' });

    const { data: stops, error } = await supabaseAdmin
      .from('garbage_stops')
      .select('id, sort_order')
      .eq('route_id', stopRow.route_id)
      .order('sort_order', { ascending: true })
      .order('id', { ascending: true });
    if (error) {
      console.error('admin garbage stops move failed:', error);
      return res.status(500).json({ success: false, message: '清運點排序失敗，請稍後再試。' });
    }

    const index = (stops || []).findIndex((s) => Number(s.id) === stopId);
    if (index < 0) return res.status(404).json({ success: false, message: '找不到這個清運點。' });
    const target = direction === 'up' ? index - 1 : index + 1;
    if (target < 0 || target >= stops.length) {
      return res.status(400).json({ success: false, message: direction === 'up' ? '清運點已在最上方。' : '清運點已在最下方。' });
    }

    const ordered = [...stops];
    [ordered[index], ordered[target]] = [ordered[target], ordered[index]];
    for (let i = 0; i < ordered.length; i += 1) {
      if (Number(ordered[i].sort_order) !== i) {
        const { error: updateError } = await supabaseAdmin
          .from('garbage_stops')
          .update({ sort_order: i, updated_at: new Date().toISOString() })
          .eq('id', ordered[i].id);
        if (updateError) console.error('admin garbage stops move update failed:', updateError);
      }
    }

    const { data: rows } = await supabaseAdmin
      .from('garbage_stops')
      .select(GARBAGE_STOP_SELECT)
      .eq('route_id', stopRow.route_id)
      .order('sort_order', { ascending: true })
      .order('id', { ascending: true });
    return res.json({ success: true, message: '清運點順序已更新。', items: rows || [] });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin garbage stops move failed:');
  }
});

// 管理端：特殊日期列表（?routeId=）
app.get('/api/admin/garbage/special-dates', async (req, res) => {
  try {
    await requireAdmin(req);
    const routeId = Number.parseInt(req.query.routeId, 10);
    if (!Number.isInteger(routeId) || routeId <= 0) {
      return res.status(400).json({ success: false, message: '路段編號不正確。' });
    }
    if (!supabaseAdmin) {
      return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未設定。' });
    }
    const { data: rows, error } = await supabaseAdmin
      .from('garbage_special_dates')
      .select('id, route_id, special_date, kind, extra_first_time, time_text, location_text, note, is_active, created_at, updated_at')
      .eq('route_id', routeId)
      .order('special_date', { ascending: false });
    if (error) {
      console.error('admin garbage special dates list failed:', error);
      return res.status(500).json({ success: false, message: '特殊日期載入失敗，請稍後再試。' });
    }
    return res.json({ success: true, items: rows || [] });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin garbage special dates list failed:');
  }
});

// 共用：特殊日期欄位驗證（新增/編輯）
// kind：'off' 停運（現有行為）／'extra' 增班（extra_first_time 必填，其餘清運點時間由後端依原路線間隔推算）
function buildGarbageSpecialPayload(body, { partial }) {
  const payload = {};

  if (!partial || body.route_id !== undefined) {
    if (body.route_id === undefined || body.route_id === null || String(body.route_id).trim() === '') {
      return { success: false, message: '缺少路段編號。' };
    }
    const routeId = Number(body.route_id);
    if (!Number.isInteger(routeId) || routeId <= 0) {
      return { success: false, message: '路段編號不正確。' };
    }
    payload.route_id = routeId;
  }
  if (!partial || body.special_date !== undefined) {
    const dateStr = String(body.special_date || '').trim();
    if (!isValidGarbageDateStr(dateStr)) {
      return { success: false, message: '日期格式不正確（YYYY-MM-DD）。' };
    }
    payload.special_date = dateStr;
  }

  // 類型：'off'（新增預設）／'extra'；編輯未帶 kind 時沿用現值（kind = null 表示不變）
  let kind = null;
  if (body.kind !== undefined) {
    if (body.kind !== 'off' && body.kind !== 'extra') {
      return { success: false, message: '類型只支援「停運」或「增班」。' };
    }
    kind = body.kind;
  } else if (!partial) {
    kind = 'off';
  }

  // 增班：第一個清運點到達時間必填（'HH:MM'）
  let extraFirstTime = null;
  if (kind === 'extra') {
    const timeStr = String(body.extra_first_time || '').trim();
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(timeStr)) {
      return { success: false, message: '增班請填第一個清運點到達時間（HH:MM，例如 06:30）。' };
    }
    extraFirstTime = timeStr;
  }

  if (!partial || body.time_text !== undefined) {
    const timeText = String(body.time_text || '').trim();
    if (timeText.length > GARBAGE_TEXT_MAX_LENGTH) {
      return { success: false, message: `時間請控制在 ${GARBAGE_TEXT_MAX_LENGTH} 字以內。` };
    }
    payload.time_text = timeText || null;
  }
  if (!partial || body.location_text !== undefined) {
    const locationText = String(body.location_text || '').trim();
    if (locationText.length > GARBAGE_TEXT_MAX_LENGTH) {
      return { success: false, message: `地點請控制在 ${GARBAGE_TEXT_MAX_LENGTH} 字以內。` };
    }
    payload.location_text = locationText || null;
  }
  if (!partial || body.note !== undefined) {
    const note = String(body.note || '').trim();
    if (note.length > GARBAGE_NOTE_MAX_LENGTH) {
      return { success: false, message: `備註請控制在 ${GARBAGE_NOTE_MAX_LENGTH} 字以內。` };
    }
    payload.note = note || null;
  }
  if (!partial || body.is_active !== undefined) {
    payload.is_active = body.is_active !== false;
  }

  // kind 專屬欄位（放在最後，避免被上面 time_text/location_text 區塊覆蓋）：
  //   增班 → extra_first_time 必填、時間/地點清空；停運 → extra_first_time 清空
  if (kind === 'extra') {
    payload.kind = 'extra';
    payload.extra_first_time = extraFirstTime;
    payload.time_text = null;
    payload.location_text = null;
  } else if (kind === 'off') {
    payload.kind = 'off';
    payload.extra_first_time = null;
  }

  // 新增時至少要有一個內容欄位（停運：時間／地點／備註；增班：第一點時間即內容）
  // （編輯不做此限制：可只切換啟用狀態，既有內容保留）
  if (!partial) {
    const hasContent =
      payload.kind === 'extra'
        ? Boolean(payload.extra_first_time || payload.note)
        : Boolean(payload.time_text || payload.location_text || payload.note);
    if (!hasContent) {
      return { success: false, message: '時間、地點、備註至少填一項（例如備註填「春節暫停」）。' };
    }
  }

  return { success: true, data: payload };
}

// 管理端：新增特殊日期
app.post('/api/admin/garbage/special-dates', async (req, res) => {
  try {
    await requireAdmin(req);
    const normalized = buildGarbageSpecialPayload(req.body || {}, { partial: false });
    if (!normalized.success) {
      return res.status(400).json({ success: false, message: normalized.message });
    }
    if (!supabaseAdmin) {
      return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未設定。' });
    }

    const { data: routeRow } = await supabaseAdmin
      .from('garbage_routes')
      .select('id')
      .eq('id', normalized.data.route_id)
      .maybeSingle();
    if (!routeRow) return res.status(404).json({ success: false, message: '找不到這個路段。' });

    // 增班：驗證該路線第一個啟用清運點已設定到達時間（作為推算間隔的基準）
    if (normalized.data.kind === 'extra') {
      const { data: firstStop } = await supabaseAdmin
        .from('garbage_stops')
        .select('id, arrival_time')
        .eq('route_id', normalized.data.route_id)
        .eq('is_active', true)
        .order('sort_order', { ascending: true })
        .limit(1)
        .maybeSingle();
      const firstTime = firstStop ? String(firstStop.arrival_time || '').trim() : '';
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(firstTime)) {
        return res.status(400).json({
          success: false,
          message: '這個路段的第一個清運點尚未設定到達時間，無法推算增班時間。請先到清運點管理補上。',
        });
      }
    }

    const { data: row, error } = await supabaseAdmin
      .from('garbage_special_dates')
      .insert(normalized.data)
      .select('id, route_id, special_date, kind, extra_first_time, time_text, location_text, note, is_active, created_at, updated_at')
      .single();
    if (error) {
      if (error.code === '23505') {
        return res.status(409).json({ success: false, message: '該日期已設定過特殊安排。' });
      }
      console.error('admin garbage special dates create failed:', error);
      return res.status(500).json({ success: false, message: '特殊日期建立失敗，請稍後再試。' });
    }
    return res.status(201).json({ success: true, message: '特殊日期已建立。', item: row });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin garbage special dates create failed:');
  }
});

// 管理端：編輯特殊日期
app.patch('/api/admin/garbage/special-dates/:id', async (req, res) => {
  try {
    await requireAdmin(req);
    const specialId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(specialId) || specialId <= 0) {
      return res.status(400).json({ success: false, message: '特殊日期編號不正確。' });
    }
    const normalized = buildGarbageSpecialPayload(req.body || {}, { partial: true });
    if (!normalized.success) {
      return res.status(400).json({ success: false, message: normalized.message });
    }
    if (Object.keys(normalized.data).length === 0) {
      return res.status(400).json({ success: false, message: '沒有可更新的欄位。' });
    }
    if (!supabaseAdmin) {
      return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未設定。' });
    }

    const { data: row, error } = await supabaseAdmin
      .from('garbage_special_dates')
      .update({ ...normalized.data, updated_at: new Date().toISOString() })
      .eq('id', specialId)
      .select('id, route_id, special_date, kind, extra_first_time, time_text, location_text, note, is_active, created_at, updated_at')
      .single();
    if (error || !row) {
      if (!row) return res.status(404).json({ success: false, message: '找不到這筆特殊日期。' });
      if (error.code === '23505') {
        return res.status(409).json({ success: false, message: '該日期已設定過特殊安排。' });
      }
      console.error('admin garbage special dates update failed:', error);
      return res.status(500).json({ success: false, message: '特殊日期更新失敗，請稍後再試。' });
    }
    return res.json({ success: true, message: '特殊日期已更新。', item: row });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin garbage special dates update failed:');
  }
});

// 管理端：刪除特殊日期
app.delete('/api/admin/garbage/special-dates/:id', async (req, res) => {
  try {
    await requireAdmin(req);
    const specialId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(specialId) || specialId <= 0) {
      return res.status(400).json({ success: false, message: '特殊日期編號不正確。' });
    }
    if (!supabaseAdmin) {
      return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未設定。' });
    }
    const { data: existing } = await supabaseAdmin
      .from('garbage_special_dates')
      .select('id')
      .eq('id', specialId)
      .maybeSingle();
    if (!existing) return res.status(404).json({ success: false, message: '找不到這筆特殊日期。' });

    const { error } = await supabaseAdmin.from('garbage_special_dates').delete().eq('id', specialId);
    if (error) {
      console.error('admin garbage special dates delete failed:', error);
      return res.status(500).json({ success: false, message: '特殊日期刪除失敗，請稍後再試。' });
    }
    return res.json({ success: true, message: '特殊日期已刪除。', data: { id: specialId } });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin garbage special dates delete failed:');
  }
});

// ============================================================================
// 瀏覽紀錄（page_views）：誰、何時、進了哪個分頁
// 規則：
//   1. 必須帶 LINE ID Token，後端以 verify 的 sub 為準（沒登入不寫入）
//   2. body 只帶頁面代碼（page）；只記里民端分頁，不記管理端
//   3. 同一人、同一頁、5 分鐘內已有紀錄就略過，仍回成功（冪等）
//   4. 前端 fire-and-forget：失敗只在後端 log，不擋里民進頁、不發通知
// ============================================================================

const PAGE_VIEW_CODES = [
  'platforms', 'intro', 'wish', 'schedule', 'bulletin', 'safety',
];
const PAGE_VIEW_DEDUP_MS = 5 * 60 * 1000;

// POST /api/page-views：記錄一次分頁瀏覽（僅里民端分頁）
app.post('/api/page-views', async (req, res) => {
  try {
    const page = String((req.body && req.body.page) || '').trim();
    if (!PAGE_VIEW_CODES.includes(page)) {
      return res.status(400).json({
        success: false,
        message: '頁面代碼不正確。',
      });
    }

    const identity = await authenticateLineIdentity(req);

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    // 5 分鐘去重：同人同頁已有紀錄就略過，仍回成功
    const dedupSince = new Date(Date.now() - PAGE_VIEW_DEDUP_MS).toISOString();
    const { data: recentRows, error: recentError } = await supabaseAdmin
      .from('page_views')
      .select('id')
      .eq('line_user_id', identity.lineUserId)
      .eq('page_code', page)
      .gte('created_at', dedupSince)
      .limit(1);

    if (recentError) {
      console.error('page view dedup check failed:', recentError);
      return res.status(500).json({
        success: false,
        message: '瀏覽紀錄寫入失敗，請稍後再試。',
      });
    }

    if (recentRows && recentRows.length > 0) {
      return res.json({
        success: true,
        message: '已記錄。',
        data: { deduped: true },
      });
    }

    const { error: insertError } = await supabaseAdmin
      .from('page_views')
      .insert({ line_user_id: identity.lineUserId, page_code: page });

    if (insertError) {
      console.error('page view insert failed:', insertError);
      return res.status(500).json({
        success: false,
        message: '瀏覽紀錄寫入失敗，請稍後再試。',
      });
    }

    // 順手補好友名單（新訪客；既有列不覆蓋），失敗只 log 不影響瀏覽紀錄
    await capturePageViewVisitor(identity.lineUserId, identity.tokenPayload);

    return res.json({
      success: true,
      message: '已記錄。',
      data: { deduped: false },
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'page view record failed:');
  }
});

// GET /api/admin/page-views：今日（台北）各頁次數 + 最近 50 筆（含姓名解析）
// 姓名優先序：報平安稱呼 → 最近一筆反映姓名 → 「未留姓名」；不回傳 line_user_id（個資最小化）
app.get('/api/admin/page-views', async (req, res) => {
  try {
    await requireAdmin(req);

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    // 時段起算（台北）：今天 0 點 / 本週週一 0 點 / 本月 1 號 0 點
    const today = getTaipeiToday();
    const dow = new Date(`${today}T00:00:00Z`).getUTCDay(); // 0=週日
    const daysSinceMonday = (dow + 6) % 7;
    const monday = new Date(new Date(`${today}T00:00:00Z`).getTime() - daysSinceMonday * 86400000)
      .toISOString()
      .slice(0, 10);
    const monthStart = `${today.slice(0, 7)}-01`;
    const periodStarts = {
      today: new Date(`${today}T00:00:00+08:00`).toISOString(),
      week: new Date(`${monday}T00:00:00+08:00`).toISOString(),
      month: new Date(`${monthStart}T00:00:00+08:00`).toISOString(),
      total: null, // 全部期間
    };

    const { data: allRows, error: allError } = await supabaseAdmin
      .from('page_views')
      .select('page_code, line_user_id, created_at')
      .in('page_code', PAGE_VIEW_CODES) // 只統計里民端分頁，舊管理頁紀錄濾掉
      .order('created_at', { ascending: true })
      .limit(50000);

    if (allError) {
      console.error('admin page views counts fetch failed:', allError);
      return res.status(500).json({
        success: false,
        message: '瀏覽紀錄載入失敗，請稍後再試。',
      });
    }

    // 各時段次數：同一人、同一頁、五分鐘內只算一次（同寫入端去重規則）
    const buildEmptyCounts = () => {
      const obj = {};
      for (const code of PAGE_VIEW_CODES) obj[code] = 0;
      return obj;
    };
    const periodCounts = {
      today: buildEmptyCounts(),
      week: buildEmptyCounts(),
      month: buildEmptyCounts(),
      total: buildEmptyCounts(),
    };
    const periodLastCounted = {
      today: new Map(),
      week: new Map(),
      month: new Map(),
      total: new Map(),
    };
    for (const row of (allRows || [])) {
      if (!Object.prototype.hasOwnProperty.call(periodCounts.total, row.page_code)) continue;
      for (const [period, startIso] of Object.entries(periodStarts)) {
        if (startIso && row.created_at < startIso) continue;
        const key = `${row.line_user_id || ''}::${row.page_code}`;
        const map = periodLastCounted[period];
        const rowTime = new Date(row.created_at).getTime();
        const lastTime = map.get(key);
        if (lastTime === undefined || rowTime - lastTime >= PAGE_VIEW_DEDUP_MS) {
          periodCounts[period][row.page_code] += 1;
          map.set(key, rowTime);
        }
      }
    }

    const { data: recentRows, error: recentError } = await supabaseAdmin
      .from('page_views')
      .select('id, line_user_id, page_code, created_at')
      .in('page_code', PAGE_VIEW_CODES) // 只撈里民端分頁，舊管理頁紀錄濾掉
      .order('created_at', { ascending: false })
      .limit(500);

    if (recentError) {
      console.error('admin page views recent fetch failed:', recentError);
      return res.status(500).json({
        success: false,
        message: '瀏覽紀錄載入失敗，請稍後再試。',
      });
    }

    // 姓名解析（同活動報名名單模式）：報平安稱呼 → 最近一筆反映姓名
    // 電話解析：報平安未退出的電話 → 最近一筆反映的電話 → null
    const userIds = [...new Set((recentRows || []).map((row) => row.line_user_id).filter(Boolean))];
    const nameMap = new Map();
    const phoneMap = new Map();
    if (userIds.length > 0) {
      const { data: safetyRows, error: safetyError } = await supabaseAdmin
        .from('safety_members')
        .select('line_user_id, display_name, phone, left_at')
        .in('line_user_id', userIds);
      if (safetyError) throw safetyError;
      for (const row of (safetyRows || [])) {
        if (row.display_name) nameMap.set(row.line_user_id, row.display_name);
        // 只取未退出（left_at IS NULL）的電話
        if (row.left_at === null && row.phone && !phoneMap.has(row.line_user_id)) {
          phoneMap.set(row.line_user_id, row.phone);
        }
      }

      const { data: feedbackRows, error: feedbackError } = await supabaseAdmin
        .from('user_feedback')
        .select('line_user_id, user_name, phone, created_at')
        .in('line_user_id', userIds)
        .order('created_at', { ascending: false });
      if (feedbackError) throw feedbackError;
      for (const row of (feedbackRows || [])) {
        if (!nameMap.has(row.line_user_id) && row.user_name) {
          nameMap.set(row.line_user_id, row.user_name);
        }
        if (!phoneMap.has(row.line_user_id) && row.phone) {
          phoneMap.set(row.line_user_id, row.phone);
        }
      }

      // 第三層姓名：好友名單的 LINE 顯示名稱（報平安 → 問題反映 → 好友名單）
      // 僅為補名稱用途，查詢失敗（如資料表尚未建立）不影響瀏覽紀錄主流程
      const unnamedIds = userIds.filter((id) => !nameMap.has(id));
      if (unnamedIds.length > 0) {
        const { data: friendRows, error: friendError } = await supabaseAdmin
          .from('line_friends')
          .select('line_user_id, display_name')
          .in('line_user_id', unnamedIds);
        if (friendError) {
          console.warn('admin page views line_friends name fetch failed:', friendError.message);
        } else {
          for (const row of (friendRows || [])) {
            if (!nameMap.has(row.line_user_id) && row.display_name) {
              nameMap.set(row.line_user_id, row.display_name);
            }
          }
        }
      }
    }

    // 一次瀏覽（session）合併：同一人、相鄰兩筆間隔 ≤ 30 分鐘合成一筆；超過 30 分鐘另開一筆
    const PAGE_VIEW_SESSION_GAP_MS = 30 * 60 * 1000;
    const byUser = new Map();
    for (const row of (recentRows || [])) {
      if (!row.line_user_id) continue;
      if (!byUser.has(row.line_user_id)) byUser.set(row.line_user_id, []);
      byUser.get(row.line_user_id).push(row); // 已按 created_at 降冪
    }

    const sessions = [];
    for (const rows of byUser.values()) {
      const asc = [...rows].reverse(); // 改升冪逐筆往後接
      let current = null;
      for (const row of asc) {
        if (current && (new Date(row.created_at).getTime() - new Date(current.ended_at).getTime()) <= PAGE_VIEW_SESSION_GAP_MS) {
          current.views.push({ page_code: row.page_code, created_at: row.created_at });
          current.ended_at = row.created_at;
        } else {
          if (current) sessions.push(current);
          current = {
            line_user_id: row.line_user_id,
            started_at: row.created_at,
            ended_at: row.created_at,
            views: [{ page_code: row.page_code, created_at: row.created_at }],
          };
        }
      }
      if (current) sessions.push(current);
    }

    sessions.sort((a, b) => new Date(b.ended_at).getTime() - new Date(a.ended_at).getTime());

    // 名稱前頭像：line_friends 的 LINE 頭像（失敗不影響列表）
    const avatarMap = await buildFriendAvatarMap([...byUser.keys()]);

    const topSessions = sessions.slice(0, 50).map((session) => ({
      name: nameMap.get(session.line_user_id) || '未留姓名',
      phone: phoneMap.get(session.line_user_id) || null,
      avatar: avatarMap.get(session.line_user_id) || null,
      started_at: session.started_at,
      ended_at: session.ended_at,
      views_count: session.views.length,
      last_page_code: session.views[session.views.length - 1].page_code,
      views: session.views,
    }));

    return res.json({
      success: true,
      data: {
        today,
        // 相容舊欄位：today_counts＝今天的去重次數
        today_counts: periodCounts.today,
        // 四段時段次數（今天／本週／本月／總計），同人同頁五分鐘只算一次
        period_counts: periodCounts,
        // 各時段起算日期（YYYY-MM-DD，台北），總計為 null
        period_dates: { today, week: monday, month: monthStart, total: null },
        sessions: topSessions,
      },
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin page views fetch failed:');
  }
});

// ============================================================================
// 官方帳號好友名單（管理端查看）
//   清單：姓名、電話、加入時間、來源、是否已退出；可搜尋姓名或電話
//   不回傳 line_user_id（個資最小化，同瀏覽紀錄慣例）
// ============================================================================

// GET /api/admin/friends?q=關鍵字
app.get('/api/admin/friends', async (req, res) => {
  try {
    await requireAdmin(req);

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    // 搜尋姓名或電話（ilike 部分 match）；去掉會干擾 PostgREST or 語法的字符
    const rawQuery = String(req.query.q || '').trim();
    const q = rawQuery.replace(/[(),%]/g, '').trim();

    let query = supabaseAdmin
      .from('line_friends')
      .select('display_name, phone, joined_at, left_at, source, picture_url')
      .order('joined_at', { ascending: false })
      .limit(500);

    if (q) {
      query = query.or(`display_name.ilike.%${q}%,phone.ilike.%${q}%`);
    }

    const { data, error } = await query;
    if (error) {
      console.error('admin friends fetch failed:', error);
      return res.status(500).json({
        success: false,
        message: '好友名單載入失敗，請稍後再試。',
      });
    }

    return res.json({
      success: true,
      data: {
        items: (data || []).map((row) => ({ ...row, avatar: row.picture_url || null })),
        q: rawQuery,
      },
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin friends fetch failed:');
  }
});

// 取得封面上傳 URL
app.post('/api/admin/events/:id/cover-upload-url', async (req, res) => {
  try {
    await requireAdmin(req);

    const eventId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(eventId) || eventId <= 0) {
      return res.status(400).json({
        success: false,
        message: '活動編號不正確。',
      });
    }

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    const { data: exist } = await supabaseAdmin
      .from('campaign_events')
      .select('id')
      .eq('id', eventId)
      .maybeSingle();
    if (!exist) {
      return res.status(404).json({
        success: false,
        message: '找不到這筆活動。',
      });
    }

    const fileUuid = generateUuidSafe();
    const storagePath = buildEventCoverStoragePath(eventId, fileUuid);
    const { data, error } = await supabaseAdmin.storage
      .from(STORAGE_BUCKET_EVENT_COVERS)
      .createSignedUploadUrl(storagePath);

    if (error || !data) {
      console.error('Event cover signed upload URL failed:', error);
      return res.status(500).json({
        success: false,
        message: '封面上傳金鑰產生失敗，請稍後再試。',
      });
    }

    return res.json({
      success: true,
      message: '封面上傳金鑰已核發，請在 10 分鐘內完成上傳。',
      data: {
        storage_path: storagePath,
        upload_url: data.signedUrl || data.url,
        upload_token: data.token || null,
        expires_in_seconds: SIGNED_UPLOAD_URL_EXPIRES_IN,
        expected_content_type: 'image/webp',
      },
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin event cover upload-url failed:');
  }
});

// 回寫封面 storage_path（上傳完成後呼叫，刪舊封面）
app.patch('/api/admin/events/:id/cover', async (req, res) => {
  try {
    await requireAdmin(req);

    const eventId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(eventId) || eventId <= 0) {
      return res.status(400).json({
        success: false,
        message: '活動編號不正確。',
      });
    }

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    const storagePath = req.body && req.body.storage_path;
    if (!storagePath || typeof storagePath !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'storage_path 為必填。',
      });
    }

    // 校驗路徑前綴必須是 covers/{eventId}/
    const expectedPrefix = `covers/${eventId}/`;
    if (!storagePath.startsWith(expectedPrefix) || !storagePath.endsWith('.webp')) {
      return res.status(400).json({
        success: false,
        message: 'storage_path 格式不正確。',
      });
    }

    const { data: current } = await supabaseAdmin
      .from('campaign_events')
      .select('id, cover_image_path')
      .eq('id', eventId)
      .single();
    const oldPath = current && current.cover_image_path;

    const { data: updated, error } = await supabaseAdmin
      .from('campaign_events')
      .update({ cover_image_path: storagePath })
      .eq('id', eventId)
      .select('id, cover_image_path')
      .single();

    if (error || !updated) {
      console.error('admin event cover patch failed:', error);
      return res.status(500).json({
        success: false,
        message: '封面更新失敗，請稍後再試。',
      });
    }

    if (oldPath && oldPath !== storagePath) {
      const { error: removeError } = await supabaseAdmin.storage
        .from(STORAGE_BUCKET_EVENT_COVERS)
        .remove([oldPath]);
      if (removeError) {
        console.error('Remove old event cover failed:', removeError);
      }
    }

    const coverUrl = await getEventCoverSignedUrl(updated.cover_image_path);

    return res.json({
      success: true,
      message: '封面已更新。',
      data: {
        id: updated.id,
        cover_image_path: updated.cover_image_path,
        cover_url: coverUrl,
      },
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin event cover patch failed:');
  }
});

// 刪除封面
app.delete('/api/admin/events/:id/cover', async (req, res) => {
  try {
    await requireAdmin(req);

    const eventId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(eventId) || eventId <= 0) {
      return res.status(400).json({
        success: false,
        message: '活動編號不正確。',
      });
    }

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    const { data: current } = await supabaseAdmin
      .from('campaign_events')
      .select('id, cover_image_path')
      .eq('id', eventId)
      .single();
    const oldPath = current && current.cover_image_path;

    if (!oldPath) {
      return res.json({
        success: true,
        message: '本筆活動目前沒有封面。',
        data: { id: eventId, cover_image_path: null, cover_url: null },
      });
    }

    const { error: removeError } = await supabaseAdmin.storage
      .from(STORAGE_BUCKET_EVENT_COVERS)
      .remove([oldPath]);
    if (removeError) {
      console.error('Remove event cover failed:', removeError);
    }

    const { error: updateError } = await supabaseAdmin
      .from('campaign_events')
      .update({ cover_image_path: null })
      .eq('id', eventId);

    if (updateError) {
      console.error('Clear event cover path failed:', updateError);
      return res.status(500).json({
        success: false,
        message: '封面路徑清空失敗，請稍後再試。',
      });
    }

    return res.json({
      success: true,
      message: '封面已刪除。',
      data: { id: eventId, cover_image_path: null, cover_url: null },
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin event cover delete failed:');
  }
});

// 取得相簿某張上傳 URL（先檢查 ≤ 6 張）
app.post('/api/admin/events/:id/album-upload-url', async (req, res) => {
  try {
    await requireAdmin(req);

    const eventId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(eventId) || eventId <= 0) {
      return res.status(400).json({
        success: false,
        message: '活動編號不正確。',
      });
    }

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    const { data: exist } = await supabaseAdmin
      .from('campaign_events')
      .select('id')
      .eq('id', eventId)
      .maybeSingle();
    if (!exist) {
      return res.status(404).json({
        success: false,
        message: '找不到這筆活動。',
      });
    }

    const { count, error: countError } = await supabaseAdmin
      .from('campaign_event_photos')
      .select('id', { count: 'exact', head: true })
      .eq('event_id', eventId);

    if (countError) {
      console.error('Event album count failed:', countError);
      return res.status(500).json({
        success: false,
        message: '相簿數量檢查失敗，請稍後再試。',
      });
    }

    if (Number(count) >= EVENT_ALBUM_MAX_PHOTOS) {
      return res.status(400).json({
        success: false,
        message: `相簿最多 ${EVENT_ALBUM_MAX_PHOTOS} 張，請先刪除舊照再上傳。`,
      });
    }

    const fileUuid = generateUuidSafe();
    const storagePath = buildEventAlbumStoragePath(eventId, fileUuid);
    const { data, error } = await supabaseAdmin.storage
      .from(STORAGE_BUCKET_EVENT_COVERS)
      .createSignedUploadUrl(storagePath);

    if (error || !data) {
      console.error('Event album signed upload URL failed:', error);
      return res.status(500).json({
        success: false,
        message: '相簿上傳金鑰產生失敗，請稍後再試。',
      });
    }

    return res.json({
      success: true,
      message: '相簿上傳金鑰已核發，請在 10 分鐘內完成上傳。',
      data: {
        storage_path: storagePath,
        upload_url: data.signedUrl || data.url,
        upload_token: data.token || null,
        expires_in_seconds: SIGNED_UPLOAD_URL_EXPIRES_IN,
        expected_content_type: 'image/webp',
      },
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin event album upload-url failed:');
  }
});

// 回寫一張相簿照片
app.post('/api/admin/events/:id/album', async (req, res) => {
  try {
    await requireAdmin(req);

    const eventId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(eventId) || eventId <= 0) {
      return res.status(400).json({
        success: false,
        message: '活動編號不正確。',
      });
    }

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    const storagePath = req.body && req.body.storage_path;
    if (!storagePath || typeof storagePath !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'storage_path 為必填。',
      });
    }

    const expectedPrefix = `albums/${eventId}/`;
    if (!storagePath.startsWith(expectedPrefix) || !storagePath.endsWith('.webp')) {
      return res.status(400).json({
        success: false,
        message: 'storage_path 格式不正確。',
      });
    }

    // 再次檢查 ≤ 6 張（避免上傳 URL 核發後又被新增）
    const { count } = await supabaseAdmin
      .from('campaign_event_photos')
      .select('id', { count: 'exact', head: true })
      .eq('event_id', eventId);

    if (Number(count) >= EVENT_ALBUM_MAX_PHOTOS) {
      // 刪除已上傳但無法寫入的檔案
      await supabaseAdmin.storage
        .from(STORAGE_BUCKET_EVENT_COVERS)
        .remove([storagePath]);
      return res.status(400).json({
        success: false,
        message: `相簿最多 ${EVENT_ALBUM_MAX_PHOTOS} 張，已超過上限。`,
      });
    }

    const { data: inserted, error: insertError } = await supabaseAdmin
      .from('campaign_event_photos')
      .insert([
        {
          event_id: eventId,
          storage_path: storagePath,
          sort_order: Number(count),
        },
      ])
      .select('id, storage_path, sort_order')
      .single();

    if (insertError || !inserted) {
      console.error('admin event album insert failed:', insertError);
      return res.status(500).json({
        success: false,
        message: '相簿照片建立失敗，請稍後再試。',
      });
    }

    let signedUrl = null;
    try {
      const { data, error } = await supabaseAdmin.storage
        .from(STORAGE_BUCKET_EVENT_COVERS)
        .createSignedUrl(inserted.storage_path, SIGNED_READ_URL_EXPIRES_IN);
      if (!error && data) {
        signedUrl = data.signedUrl;
      }
    } catch (err) {
      console.error('admin event album signed URL error:', err.message);
    }

    return res.status(201).json({
      success: true,
      message: '相簿照片已新增。',
      data: {
        id: inserted.id,
        storage_path: inserted.storage_path,
        sort_order: inserted.sort_order,
        signed_url: signedUrl,
      },
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin event album insert failed:');
  }
});

// 刪除單張相簿照片
app.delete('/api/admin/events/:id/album/:photoId', async (req, res) => {
  try {
    await requireAdmin(req);

    const eventId = Number.parseInt(req.params.id, 10);
    const photoId = Number.parseInt(req.params.photoId, 10);
    if (!Number.isInteger(eventId) || eventId <= 0 || !Number.isInteger(photoId) || photoId <= 0) {
      return res.status(400).json({
        success: false,
        message: '編號不正確。',
      });
    }

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    const { data: photo } = await supabaseAdmin
      .from('campaign_event_photos')
      .select('id, event_id, storage_path')
      .eq('id', photoId)
      .eq('event_id', eventId)
      .maybeSingle();

    if (!photo) {
      return res.status(404).json({
        success: false,
        message: '找不到這張相簿照片。',
      });
    }

    const { error: deleteError } = await supabaseAdmin
      .from('campaign_event_photos')
      .delete()
      .eq('id', photoId)
      .eq('event_id', eventId);

    if (deleteError) {
      console.error('admin event album delete failed:', deleteError);
      return res.status(500).json({
        success: false,
        message: '相簿照片刪除失敗，請稍後再試。',
      });
    }

    if (photo.storage_path) {
      const { error: removeError } = await supabaseAdmin.storage
        .from(STORAGE_BUCKET_EVENT_COVERS)
        .remove([photo.storage_path]);
      if (removeError) {
        console.error('Remove event album file failed:', removeError);
      }
    }

    return res.json({
      success: true,
      message: '相簿照片已刪除。',
      data: { id: photoId, event_id: eventId },
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin event album delete failed:');
  }
});

// 通知已報名者
app.post('/api/admin/events/:id/notify-rsvp', async (req, res) => {
  try {
    await requireAdmin(req);

    const eventId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(eventId) || eventId <= 0) {
      return res.status(400).json({
        success: false,
        message: '活動編號不正確。',
      });
    }

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    if (!lineClient) {
      return res.status(500).json({
        success: false,
        message: '尚未設定 LINE Messaging API 權杖（LINE_CHANNEL_ACCESS_TOKEN），無法發送通知。',
      });
    }

    const { data: eventRow } = await supabaseAdmin
      .from('campaign_events')
      .select('id, title, start_at, location, is_published')
      .eq('id', eventId)
      .maybeSingle();

    if (!eventRow) {
      return res.status(404).json({
        success: false,
        message: '找不到這筆活動。',
      });
    }

    const { data: rsvpRows, error: rsvpError } = await supabaseAdmin
      .from('event_rsvps')
      .select('line_user_id')
      .eq('event_id', eventId);

    if (rsvpError) {
      console.error('notify-rsvp fetch failed:', rsvpError);
      return res.status(500).json({
        success: false,
        message: '報名名單讀取失敗，請稍後再試。',
      });
    }

    const recipients = (rsvpRows || [])
      .map((r) => r.line_user_id)
      .filter(Boolean);

    const attempted = recipients.length;
    if (attempted === 0) {
      return res.json({
        success: true,
        message: '目前沒有已報名者，無需通知。',
        data: { attempted: 0, succeeded: 0, failed: 0 },
      });
    }

    const messageText = buildEventRsvpNotifyText(eventRow);
    let succeeded = 0;
    let failed = 0;

    // 逐一發送（pushMessage 支援多人，但逐一以便精確計數成功/失敗）
    for (const userId of recipients) {
      try {
        await lineClient.pushMessage({
          to: userId,
          messages: [{ type: 'text', text: messageText }],
        });
        succeeded += 1;
      } catch (err) {
        console.error('pushMessage failed for', userId, err.message);
        failed += 1;
      }
    }

    return res.json({
      success: true,
      message: `通知已發送：嘗試 ${attempted} 人，成功 ${succeeded} 人，失敗 ${failed} 人。`,
      data: { attempted, succeeded, failed },
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin event notify-rsvp failed:');
  }
});

// 通知曾使用許願池的里民（user_feedback distinct line_user_id）
app.post('/api/admin/events/:id/notify-wish-pool', async (req, res) => {
  try {
    await requireAdmin(req);

    const eventId = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(eventId) || eventId <= 0) {
      return res.status(400).json({
        success: false,
        message: '活動編號不正確。',
      });
    }

    if (!supabaseAdmin) {
      return res.status(500).json({
        success: false,
        message: 'Supabase Service Role 尚未設定。',
      });
    }

    if (!lineClient) {
      return res.status(500).json({
        success: false,
        message: '尚未設定 LINE Messaging API 權杖（LINE_CHANNEL_ACCESS_TOKEN），無法發送通知。',
      });
    }

    const { data: eventRow } = await supabaseAdmin
      .from('campaign_events')
      .select('id, title, start_at, location, is_published')
      .eq('id', eventId)
      .maybeSingle();

    if (!eventRow) {
      return res.status(404).json({
        success: false,
        message: '找不到這筆活動。',
      });
    }

    const { data: feedbackRows, error: feedbackError } = await supabaseAdmin
      .from('user_feedback')
      .select('line_user_id')
      .not('line_user_id', 'is', null);

    if (feedbackError) {
      console.error('notify-wish-pool fetch failed:', feedbackError);
      return res.status(500).json({
        success: false,
        message: '反映里民名單讀取失敗，請稍後再試。',
      });
    }

    const distinctSet = new Set();
    for (const row of (feedbackRows || [])) {
      if (row.line_user_id) distinctSet.add(row.line_user_id);
    }
    const recipients = Array.from(distinctSet);

    const attempted = recipients.length;
    if (attempted === 0) {
      return res.json({
        success: true,
        message: '目前沒有曾反映過的里民，無需通知。',
        data: { attempted: 0, succeeded: 0, failed: 0 },
      });
    }

    if (attempted > EVENT_NOTIFY_RECIPIENT_HARD_LIMIT) {
      return res.status(400).json({
        success: false,
        message: `通知對象共 ${attempted} 人，超過第一版上限 ${EVENT_NOTIFY_RECIPIENT_HARD_LIMIT} 人，暫不發送。`,
      });
    }

    const messageText = buildEventNewEventNotifyText(eventRow);
    let succeeded = 0;
    let failed = 0;

    for (const userId of recipients) {
      try {
        await lineClient.pushMessage({
          to: userId,
          messages: [{ type: 'text', text: messageText }],
        });
        succeeded += 1;
      } catch (err) {
        console.error('pushMessage failed for', userId, err.message);
        failed += 1;
      }
    }

    return res.json({
      success: true,
      message: `通知已發送：嘗試 ${attempted} 人，成功 ${succeeded} 人，失敗 ${failed} 人。`,
      data: { attempted, succeeded, failed },
    });
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin event notify-wish-pool failed:');
  }
});

// ============================================================================
// 報平安（safety）：管理端 API（requireAdmin 雙重檢查）
//   - 名單只列活躍會員（left_at IS NULL）；退出者不出現、不計未簽
//   - derived 欄位後端計算：checked_in_today / today_checkin_at / last_checkin_date
//     / last_checkin_at / missing_days / needs_care
//   - missing_days = 今天(台灣) - max(最後簽到日, baseline_date)；今天已簽 = 0
//   - 待關懷（needs_care）= 活躍且今日未簽且 missing_days >= SAFETY_CARE_MISSING_DAYS(3)
//   - 第一期通知：僅後台亮「待關懷」，不自動對外宣布、不自動群發
// ============================================================================

const SAFETY_ADMIN_FILTERS = new Set(['all', 'checked', 'unchecked', 'care', 'pending']);

// 與會員 + 簽到紀錄計算 derived 欄位
// 第四期：approval_status 進入回傳；needs_care 僅對 approved 有效
// （pending 不算待關懷/今日未簽；rejected 不會進名單但此函式仍可安全呼叫）
function buildSafetyAdminItem(memberRow, checkinRows, latestCare) {
  const today = getTaipeiToday();
  const approvalStatus = memberRow.approval_status || 'approved';
  const todayCheckin = checkinRows.find((c) => c.checkin_date === today) || null;
  let lastCheckin = null;
  for (const c of checkinRows) {
    if (!lastCheckin || c.checkin_date > lastCheckin.checkin_date) {
      lastCheckin = c;
    }
  }

  let missingDays = 0;
  if (!todayCheckin) {
    // baseline_date 之後沒簽（或重新加入前的舊簽到不算）→ 從 max(最後簽到日, baseline_date) 起算
    const fromDate =
      lastCheckin && lastCheckin.checkin_date > memberRow.baseline_date
        ? lastCheckin.checkin_date
        : memberRow.baseline_date;
    missingDays = Math.max(0, dateDaysDiff(fromDate, today));
  }

  // 暫不提醒幹部：到期日當天（snooze_until >= today）仍暫停，隔天自動恢復
  // 暫停只影響 needs_care（待關懷篩選 + 早上幹部推播）；missing_days 與晚間催本人照常
  const snoozeUntil = memberRow.admin_notify_snooze_until || null;
  const snoozeActive = Boolean(snoozeUntil) && snoozeUntil >= today;

  return {
    id: memberRow.id,
    display_name: memberRow.display_name || '',
    phone: memberRow.phone || '',
    contact_name: memberRow.contact_name || '',
    contact_phone: memberRow.contact_phone || '',
    joined_at: memberRow.joined_at,
    baseline_date: memberRow.baseline_date,
    approval_status: approvalStatus,
    birth_year: memberRow.birth_year || null,
    applied_at: memberRow.applied_at || null,
    reviewed_at: memberRow.reviewed_at || null,
    reviewed_by: memberRow.reviewed_by || null,
    reject_reason: memberRow.reject_reason || null,
    today,
    checked_in_today: Boolean(todayCheckin),
    today_checkin_at: todayCheckin ? todayCheckin.created_at : null,
    last_checkin_date: lastCheckin ? lastCheckin.checkin_date : null,
    last_checkin_at: lastCheckin ? lastCheckin.created_at : null,
    missing_days: missingDays,
    needs_care:
      approvalStatus === 'approved' && !todayCheckin && missingDays >= SAFETY_CARE_MISSING_DAYS && !snoozeActive,
    admin_notify_snoozed: snoozeActive,
    admin_notify_snooze_until: snoozeUntil,
    latest_care: latestCare
      ? {
          method: latestCare.method,
          note: latestCare.note || '',
          created_by: latestCare.created_by,
          created_at: latestCare.created_at,
        }
      : null,
  };
}

// GET /api/admin/safety：報平安名單 + 五組篩選計數（第四期：+ pending 待審核）
// 名單 = 活躍（left_at IS NULL）且 approval_status IN (approved, pending)
// rejected 不顯示（里民再申請時會以 pending 回到名單）
// 注意：村里規模（數十人）下直接撈全部簽到/關懷紀錄後在 Node 端彙總；
// 名單成長到上千人時可改 PostgREST aggregate 或 RPC 優化
app.get('/api/admin/safety', async (req, res) => {
  let identity;
  try {
    identity = await requireAdmin(req);
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin/safety list auth failed');
  }

  if (!supabaseAdmin) {
    return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未完成設定。' });
  }

  const filterParam = String(req.query.filter || 'all').trim();
  const filter = SAFETY_ADMIN_FILTERS.has(filterParam) ? filterParam : 'all';

  try {
    const [{ data: members, error: membersError }] = await Promise.all([
      supabaseAdmin
        .from('safety_members')
        .select(
          'id, line_user_id, display_name, phone, contact_name, contact_phone, joined_at, baseline_date, left_at, approval_status, applied_at, reviewed_at, reviewed_by, birth_year, reject_reason'
        )
        .is('left_at', null)
        .neq('approval_status', 'rejected')
        .order('display_name', { ascending: true }),
    ]);
    if (membersError) throw membersError;

    const memberIds = (members || []).map((m) => m.id);
    let checkins = [];
    let careLogs = [];
    if (memberIds.length > 0) {
      const [checkinsRes, careRes] = await Promise.all([
        supabaseAdmin
          .from('safety_checkins')
          .select('member_id, checkin_date, created_at')
          .in('member_id', memberIds),
        supabaseAdmin
          .from('safety_care_logs')
          .select('id, member_id, method, note, created_by, created_at')
          .in('member_id', memberIds)
          .order('created_at', { ascending: false }),
      ]);
      if (checkinsRes.error) throw checkinsRes.error;
      if (careRes.error) throw careRes.error;
      checkins = checkinsRes.data || [];
      careLogs = careRes.data || [];
    }

    // 彙總：每人簽到列表 + 最新一筆關懷
    const checkinsByMember = new Map();
    for (const c of checkins) {
      if (!checkinsByMember.has(c.member_id)) checkinsByMember.set(c.member_id, []);
      checkinsByMember.get(c.member_id).push(c);
    }
    const latestCareByMember = new Map();
    for (const log of careLogs) {
      if (!latestCareByMember.has(log.member_id)) latestCareByMember.set(log.member_id, log);
    }

    const items = (members || []).map((m) =>
      buildSafetyAdminItem(m, checkinsByMember.get(m.id) || [], latestCareByMember.get(m.id) || null)
    );

    // 名稱前頭像：line_friends 的 LINE 頭像（失敗不影響名單）
    const avatarMap = await buildFriendAvatarMap((members || []).map((m) => m.line_user_id));
    const itemById = new Map(items.map((item) => [item.id, item]));
    for (const m of (members || [])) {
      const item = itemById.get(m.id);
      if (item) item.avatar = avatarMap.get(m.line_user_id) || null;
    }

    // 排序：待審核最上（新申請在前）→ 待關懷（未簽天數多者在前）→ 其餘未簽 → 已簽
    items.sort((a, b) => {
      const aPending = a.approval_status === 'pending';
      const bPending = b.approval_status === 'pending';
      if (aPending !== bPending) return aPending ? -1 : 1;
      if (aPending && bPending) {
        return String(b.applied_at || '').localeCompare(String(a.applied_at || ''));
      }
      if (a.needs_care !== b.needs_care) return a.needs_care ? -1 : 1;
      if (a.checked_in_today !== b.checked_in_today) return a.checked_in_today ? 1 : -1;
      if (a.missing_days !== b.missing_days) return b.missing_days - a.missing_days;
      return a.display_name.localeCompare(b.display_name, 'zh-TW');
    });

    // 計數：全部 = approved + pending；checked/unchecked/care 僅 approved；pending = 待審核數
    const approvedItems = items.filter((i) => i.approval_status === 'approved');
    const pendingItems = items.filter((i) => i.approval_status === 'pending');
    const counts = {
      all: items.length,
      checked: approvedItems.filter((i) => i.checked_in_today).length,
      unchecked: approvedItems.filter((i) => !i.checked_in_today).length,
      care: approvedItems.filter((i) => i.needs_care).length,
      pending: pendingItems.length,
    };

    const filteredItems =
      filter === 'checked'
        ? approvedItems.filter((i) => i.checked_in_today)
        : filter === 'unchecked'
          ? approvedItems.filter((i) => !i.checked_in_today)
          : filter === 'care'
            ? approvedItems.filter((i) => i.needs_care)
            : filter === 'pending'
              ? pendingItems
              : items;

    return res.json({
      success: true,
      data: {
        items: filteredItems,
        counts,
        filter,
        today: getTaipeiToday(),
      },
    });
  } catch (error) {
    console.error('admin/safety list failed:', error);
    return res.status(500).json({ success: false, message: '報平安名單讀取失敗，請稍後再試。' });
  }
});

// GET /api/admin/safety/:id：單筆詳情（含近期簽到與關懷歷史）
app.get('/api/admin/safety/:id', async (req, res) => {
  let identity;
  try {
    identity = await requireAdmin(req);
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin/safety detail auth failed');
  }

  if (!supabaseAdmin) {
    return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未完成設定。' });
  }

  const memberId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(memberId) || memberId <= 0) {
    return res.status(400).json({ success: false, message: '名單編號不正確。' });
  }

  try {
    const { data: memberRow, error: memberError } = await supabaseAdmin
      .from('safety_members')
      .select(
        'id, line_user_id, display_name, phone, contact_name, contact_phone, joined_at, baseline_date, left_at, admin_notify_snooze_until, approval_status, applied_at, reviewed_at, reviewed_by, birth_year, reject_reason'
      )
      .eq('id', memberId)
      .maybeSingle();
    if (memberError) throw memberError;
    if (!memberRow) {
      return res.status(404).json({ success: false, message: '找不到這位里民。' });
    }

    const [checkinsRes, careRes] = await Promise.all([
      supabaseAdmin
        .from('safety_checkins')
        .select('id, checkin_date, created_at')
        .eq('member_id', memberId)
        .order('checkin_date', { ascending: false })
        .limit(30),
      supabaseAdmin
        .from('safety_care_logs')
        .select('id, method, note, created_by, created_at')
        .eq('member_id', memberId)
        .order('created_at', { ascending: false })
        .limit(50),
    ]);
    if (checkinsRes.error) throw checkinsRes.error;
    if (careRes.error) throw careRes.error;

    const checkinRows = checkinsRes.data || [];
    const careRows = careRes.data || [];

    // 活躍者用完整 derived；已退出者仍可看資料（標示 left 狀態）
    const isActive = !memberRow.left_at;
    const summary = isActive
      ? buildSafetyAdminItem(memberRow, checkinRows, careRows[0] || null)
      : {
          ...buildSafetyAdminItem({ ...memberRow, baseline_date: memberRow.baseline_date }, [], null),
          checked_in_today: false,
          needs_care: false,
        };

    // 名稱前頭像：line_friends 的 LINE 頭像（失敗不影響詳情）
    const avatarMap = await buildFriendAvatarMap([memberRow.line_user_id]);

    return res.json({
      success: true,
      data: {
        ...summary,
        avatar: avatarMap.get(memberRow.line_user_id) || null,
        is_active: isActive,
        left_at: memberRow.left_at || null,
        checkins: checkinRows,
        care_logs: careRows,
      },
    });
  } catch (error) {
    console.error('admin/safety detail failed:', error);
    return res.status(500).json({ success: false, message: '報平安詳情讀取失敗，請稍後再試。' });
  }
});

// POST /api/admin/safety/:id/care：標記關懷（已電訪 / 已家訪 + 一句備註）
app.post('/api/admin/safety/:id/care', async (req, res) => {
  let identity;
  try {
    identity = await requireAdmin(req);
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin/safety care auth failed');
  }

  if (!supabaseAdmin) {
    return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未完成設定。' });
  }

  const memberId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(memberId) || memberId <= 0) {
    return res.status(400).json({ success: false, message: '名單編號不正確。' });
  }

  const method = String((req.body && req.body.method) || '').trim();
  if (method !== '已電訪' && method !== '已家訪') {
    return res.status(400).json({ success: false, message: '關懷方式需為「已電訪」或「已家訪」。' });
  }
  const note = String((req.body && req.body.note) || '').trim().slice(0, SAFETY_NOTE_MAX_LENGTH);

  try {
    const { data: memberRow, error: memberError } = await supabaseAdmin
      .from('safety_members')
      .select('id, left_at, approval_status')
      .eq('id', memberId)
      .maybeSingle();
    if (memberError) throw memberError;
    if (!memberRow) {
      return res.status(404).json({ success: false, message: '找不到這位里民。' });
    }
    if (memberRow.left_at) {
      return res.status(400).json({ success: false, message: '這位里民已退出報平安，無需關懷。' });
    }
    if (memberRow.approval_status !== 'approved') {
      return res.status(400).json({ success: false, message: '申請尚未核准，無法標記關懷。' });
    }

    const { data: inserted, error: insertError } = await supabaseAdmin
      .from('safety_care_logs')
      .insert([{ member_id: memberId, method, note: note || null, created_by: identity.lineUserId }])
      .select('id, member_id, method, note, created_by, created_at')
      .single();
    if (insertError) throw insertError;

    return res.status(201).json({
      success: true,
      message: `已記錄：${method}。`,
      data: { care: inserted },
    });
  } catch (error) {
    console.error('admin/safety care failed:', error);
    return res.status(500).json({ success: false, message: '關懷紀錄儲存失敗，請稍後再試。' });
  }
});

// POST /api/admin/safety/:id/snooze：暫不提醒幹部 3 天
// - 天數後端寫死 3 天（當天+3），不收前端任何參數；要再停必須到期後再按一次
// - 只關閉待關懷篩選與早上幹部推播；本人晚間催簽照常、missing_days 照算
// - 標記已電訪/已家訪不會自動暫停（兩個獨立操作）
// - 關懷歷史寫一筆 method='暫停幹部通知'；無取消暫停功能，到期自動恢復
app.post('/api/admin/safety/:id/snooze', async (req, res) => {
  let identity;
  try {
    identity = await requireAdmin(req);
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin/safety snooze auth failed');
  }

  if (!supabaseAdmin) {
    return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未完成設定。' });
  }

  const memberId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(memberId) || memberId <= 0) {
    return res.status(400).json({ success: false, message: '名單編號不正確。' });
  }

  try {
    const { data: memberRow, error: memberError } = await supabaseAdmin
      .from('safety_members')
      .select('id, left_at, approval_status')
      .eq('id', memberId)
      .maybeSingle();
    if (memberError) throw memberError;
    if (!memberRow) {
      return res.status(404).json({ success: false, message: '找不到這位里民。' });
    }
    if (memberRow.left_at) {
      return res.status(400).json({ success: false, message: '這位里民已退出報平安，無需暫停。' });
    }
    if (memberRow.approval_status !== 'approved') {
      return res.status(400).json({ success: false, message: '申請尚未核准，暫停幹部通知僅對已核准會員有意義。' });
    }

    const today = getTaipeiToday();
    const until = addDaysToTaipeiDate(today, SAFETY_SNOOZE_DAYS);
    if (!until || until <= today) {
      return res.status(500).json({ success: false, message: '暫停日期計算失敗，請稍後再試。' });
    }

    // 先更新到期日（主要效果），再寫關懷紀錄（稽核軌跡）
    const { error: updateError } = await supabaseAdmin
      .from('safety_members')
      .update({ admin_notify_snooze_until: until })
      .eq('id', memberId)
      .is('left_at', null);
    if (updateError) throw updateError;

    const untilDisplay = until.split('-').join('/');
    const { data: careLog, error: careError } = await supabaseAdmin
      .from('safety_care_logs')
      .insert([
        {
          member_id: memberId,
          method: '暫停幹部通知',
          note: `至 ${untilDisplay}（${SAFETY_SNOOZE_DAYS} 天）`,
          created_by: identity.lineUserId,
        },
      ])
      .select('id, member_id, method, note, created_by, created_at')
      .single();
    if (careError) {
      // 暫停已儲存但紀錄寫入失敗：回明確錯誤，管理員重按一次會補上紀錄，不留假紀錄
      console.error('admin/safety snooze care log failed:', careError);
      return res.status(500).json({
        success: false,
        message: `暫停已儲存（至 ${untilDisplay}），但關懷紀錄寫入失敗，請再按一次以補上紀錄。`,
        data: { snooze_until: until },
      });
    }

    return res.status(201).json({
      success: true,
      message: `已暫停幹部通知 ${SAFETY_SNOOZE_DAYS} 天（至 ${untilDisplay}）。`,
      data: { snooze_until: until, care: careLog },
    });
  } catch (error) {
    console.error('admin/safety snooze failed:', error);
    return res.status(500).json({ success: false, message: '暫停幹部通知失敗，請稍後再試。' });
  }
});

// POST /api/admin/safety/:id/approve：核准加入申請（第四期）
// - 適用 pending 與 rejected（幹部反悔可直接核准）；已 approved 冪等回 200
// - 核准動作：approval_status='approved'、寫入 reviewed_at / reviewed_by、
//   清 reject_reason、baseline_date 重設為核准當天（台灣日期，避免一核准就待關懷）、
//   清 admin_notify_snooze_until（重申請前殘留的暫停無意義）
// - 不寫 safety_care_logs（審核軌跡 = reviewed_* 欄位；關懷紀錄是另一件事）
app.post('/api/admin/safety/:id/approve', async (req, res) => {
  let identity;
  try {
    identity = await requireAdmin(req);
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin/safety approve auth failed');
  }

  if (!supabaseAdmin) {
    return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未完成設定。' });
  }

  const memberId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(memberId) || memberId <= 0) {
    return res.status(400).json({ success: false, message: '名單編號不正確。' });
  }

  try {
    const { data: memberRow, error: memberError } = await supabaseAdmin
      .from('safety_members')
      .select('id, left_at, approval_status, display_name')
      .eq('id', memberId)
      .maybeSingle();
    if (memberError) throw memberError;
    if (!memberRow) {
      return res.status(404).json({ success: false, message: '找不到這位里民。' });
    }
    if (memberRow.left_at) {
      return res.status(400).json({ success: false, message: '這位里民已退出報平安。' });
    }
    if (memberRow.approval_status === 'approved') {
      return res.json({ success: true, message: '此申請已核准，無需重複操作。', data: { approval_status: 'approved' } });
    }

    const { data: updated, error: updateError } = await supabaseAdmin
      .from('safety_members')
      .update({
        approval_status: 'approved',
        reviewed_at: new Date().toISOString(),
        reviewed_by: identity.lineUserId,
        reject_reason: null,
        baseline_date: getTaipeiToday(),
        admin_notify_snooze_until: null,
      })
      .eq('id', memberId)
      .select('id, approval_status, reviewed_at, reviewed_by, baseline_date')
      .single();
    if (updateError) throw updateError;

    return res.json({
      success: true,
      message: '已核准加入，對方現在可以開始天天報平安。',
      data: { approval: updated },
    });
  } catch (error) {
    console.error('admin/safety approve failed:', error);
    return res.status(500).json({ success: false, message: '核准失敗，請稍後再試。' });
  }
});

// POST /api/admin/safety/:id/reject：不通過申請（第四期）
// - 僅 pending 可不通過（approved 要移除請走里民自行退出；第一期無此按鈕）
// - reason 選填 ≤ 200 字；rejected 可再改 reason（維持 rejected）
app.post('/api/admin/safety/:id/reject', async (req, res) => {
  let identity;
  try {
    identity = await requireAdmin(req);
  } catch (error) {
    return handleAuthOrServerError(res, error, 'admin/safety reject auth failed');
  }

  if (!supabaseAdmin) {
    return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未完成設定。' });
  }

  const memberId = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(memberId) || memberId <= 0) {
    return res.status(400).json({ success: false, message: '名單編號不正確。' });
  }

  const reason = String((req.body && req.body.reason) || '').trim().slice(0, SAFETY_REJECT_REASON_MAX_LENGTH);

  try {
    const { data: memberRow, error: memberError } = await supabaseAdmin
      .from('safety_members')
      .select('id, left_at, approval_status')
      .eq('id', memberId)
      .maybeSingle();
    if (memberError) throw memberError;
    if (!memberRow) {
      return res.status(404).json({ success: false, message: '找不到這位里民。' });
    }
    if (memberRow.left_at) {
      return res.status(400).json({ success: false, message: '這位里民已退出報平安。' });
    }
    if (memberRow.approval_status === 'approved') {
      return res.status(400).json({ success: false, message: '已核准的會員不可改為不通過。' });
    }

    const { data: updated, error: updateError } = await supabaseAdmin
      .from('safety_members')
      .update({
        approval_status: 'rejected',
        reject_reason: reason || null,
        reviewed_at: new Date().toISOString(),
        reviewed_by: identity.lineUserId,
      })
      .eq('id', memberId)
      .select('id, approval_status, reject_reason, reviewed_at, reviewed_by')
      .single();
    if (updateError) throw updateError;

    return res.json({
      success: true,
      message: '已標記為不通過，對方可修改資料後重新申請。',
      data: { approval: updated },
    });
  } catch (error) {
    console.error('admin/safety reject failed:', error);
    return res.status(500).json({ success: false, message: '操作失敗，請稍後再試。' });
  }
});

// ============================================================================
// 報平安第二期：排程通知（Vercel Cron）
// - GET  /api/cron/safety-reminders/:type（Vercel Cron 用；Cron 不保留 query string，故用路徑區分）
// - GET|POST /api/cron/safety-reminders（?type= 或 body { type }，本機手動測試用，保留）
// - 驗證：Authorization: Bearer <CRON_SECRET>；未設 CRON_SECRET 回 503、不符回 401
// - 冪等：safety_notification_logs UNIQUE(notify_type, line_user_id, notify_date)
// - 成功才寫 log；單人 push 失敗不阻塞其他人
// - 家人（contact_phone）不做任何通知
// ============================================================================

const SAFETY_CRON_TYPES = new Set(['resident', 'admin']);
const SAFETY_NOTIFY_RESIDENT = 'resident_same_day';
const SAFETY_NOTIFY_ADMIN = 'admin_care';
const SAFETY_ADMIN_CARE_NAME_PREVIEW = 3;

function buildSafetyLiffTabUrl(tab) {
  if (LIFF_ID) return `https://liff.line.me/${LIFF_ID}?tab=${tab}`;
  return `${LIFF_FORM_URL}?tab=${tab}`;
}

// 文案固定，語氣溫和，不含「出事／意外」等字眼
function buildSafetyResidentReminderText() {
  return ['今天還沒報平安，點這裡補按即可。', buildSafetyLiffTabUrl('safety')].join('\n');
}

function buildSafetyAdminCareText(careItems) {
  const count = careItems.length;
  const nameList = careItems
    .slice(0, SAFETY_ADMIN_CARE_NAME_PREVIEW)
    .map((item) => item.display_name || '里民')
    .join('、');
  const namesPart = count > SAFETY_ADMIN_CARE_NAME_PREVIEW ? `（${nameList}等）` : `（${nameList}）`;
  return [
    `報平安：目前有 ${count} 位待關懷${namesPart}，請至後台查看。`,
    buildSafetyLiffTabUrl('admin'),
  ].join('\n');
}

// 撈今天某類型已發過通知的收件人（冪等排除用）
async function fetchTodaySafetyNotifiedIds(notifyType, today) {
  const { data, error } = await supabaseAdmin
    .from('safety_notification_logs')
    .select('line_user_id')
    .eq('notify_type', notifyType)
    .eq('notify_date', today);
  if (error) throw error;
  return new Set((data || []).map((row) => row.line_user_id));
}

// 成功才寫 log；UNIQUE 擋重複，ignoreDuplicates 防 cron 重跑撞鍵
async function recordSafetyNotificationLog(lineUserId, notifyType, today) {
  const { error } = await supabaseAdmin
    .from('safety_notification_logs')
    .upsert(
      [{ line_user_id: lineUserId, notify_type: notifyType, notify_date: today }],
      { onConflict: 'notify_type,line_user_id,notify_date', ignoreDuplicates: true }
    );
  if (error) throw error;
}

function checkSafetyCronAuth(req) {
  const secret = process.env.CRON_SECRET || '';
  if (!secret) {
    return { ok: false, status: 503, message: '環境變數 CRON_SECRET 尚未設定，排程通知已停用。' };
  }
  const authHeader = req.headers && req.headers.authorization;
  if (authHeader !== `Bearer ${secret}`) {
    return { ok: false, status: 401, message: '排程通知驗證失敗。' };
  }
  return { ok: true };
}

// type=resident：催本人（活躍且今日未簽，含今天剛加入尚未簽到者）
// 第四期：僅已核准會員（pending / rejected 不催）
async function runSafetyResidentReminders(today) {
  const { data: members, error: membersError } = await supabaseAdmin
    .from('safety_members')
    .select('id, line_user_id')
    .is('left_at', null)
    .eq('approval_status', 'approved');
  if (membersError) throw membersError;

  const activeMembers = members || [];
  if (activeMembers.length === 0) {
    return { attempted: 0, succeeded: 0, failed: 0, skipped: 0 };
  }

  const { data: todayCheckins, error: checkinsError } = await supabaseAdmin
    .from('safety_checkins')
    .select('member_id')
    .in('member_id', activeMembers.map((m) => m.id))
    .eq('checkin_date', today);
  if (checkinsError) throw checkinsError;

  const checkedMemberIds = new Set((todayCheckins || []).map((c) => c.member_id));
  const uncheckedMembers = activeMembers.filter((m) => !checkedMemberIds.has(m.id));

  const alreadyNotified = await fetchTodaySafetyNotifiedIds(SAFETY_NOTIFY_RESIDENT, today);
  const targets = uncheckedMembers.filter((m) => m.line_user_id && !alreadyNotified.has(m.line_user_id));
  const skipped = uncheckedMembers.length - targets.length;

  const messageText = buildSafetyResidentReminderText();
  let succeeded = 0;
  let failed = 0;
  for (const member of targets) {
    try {
      await lineClient.pushMessage({
        to: member.line_user_id,
        messages: [{ type: 'text', text: messageText }],
      });
      await recordSafetyNotificationLog(member.line_user_id, SAFETY_NOTIFY_RESIDENT, today);
      succeeded += 1;
    } catch (err) {
      // 失敗不阻塞其他人、不寫 log（當天不重試，下次 cron 是隔天）
      console.error('safety resident reminder pushMessage failed for', member.line_user_id, err.message);
      failed += 1;
    }
  }

  return { attempted: targets.length, succeeded, failed, skipped };
}

// type=admin：通知幹部（待關懷名單，計算沿用既有 buildSafetyAdminItem，不重寫）
// 第四期：僅撈已核准會員（needs_care 對 pending 恆 false，撈取直接排除更省）
async function runSafetyAdminCareNotifications(today) {
  const { data: members, error: membersError } = await supabaseAdmin
    .from('safety_members')
    .select(
      'id, line_user_id, display_name, phone, contact_name, contact_phone, joined_at, baseline_date, left_at, admin_notify_snooze_until, approval_status'
    )
    .is('left_at', null)
    .eq('approval_status', 'approved');
  if (membersError) throw membersError;

  const activeMembers = members || [];
  const checkinsByMember = new Map();
  if (activeMembers.length > 0) {
    const { data: checkins, error: checkinsError } = await supabaseAdmin
      .from('safety_checkins')
      .select('member_id, checkin_date, created_at')
      .in('member_id', activeMembers.map((m) => m.id));
    if (checkinsError) throw checkinsError;
    for (const checkin of checkins || []) {
      if (!checkinsByMember.has(checkin.member_id)) checkinsByMember.set(checkin.member_id, []);
      checkinsByMember.get(checkin.member_id).push(checkin);
    }
  }

  const careItems = activeMembers
    .map((m) => buildSafetyAdminItem(m, checkinsByMember.get(m.id) || [], null))
    .filter((item) => item.needs_care);

  // 當天沒有待關懷 → 不發任何訊息
  if (careItems.length === 0) {
    return { attempted: 0, succeeded: 0, failed: 0, skipped: 0, care_count: 0 };
  }

  const adminIds = [...adminLineUserIds];
  const alreadyNotified = await fetchTodaySafetyNotifiedIds(SAFETY_NOTIFY_ADMIN, today);
  const targets = adminIds.filter((id) => !alreadyNotified.has(id));
  const skipped = adminIds.length - targets.length;

  const messageText = buildSafetyAdminCareText(careItems);
  let succeeded = 0;
  let failed = 0;
  for (const adminId of targets) {
    try {
      await lineClient.pushMessage({
        to: adminId,
        messages: [{ type: 'text', text: messageText }],
      });
      await recordSafetyNotificationLog(adminId, SAFETY_NOTIFY_ADMIN, today);
      succeeded += 1;
    } catch (err) {
      console.error('safety admin care pushMessage failed for', adminId, err.message);
      failed += 1;
    }
  }

  return { attempted: targets.length, succeeded, failed, skipped, care_count: careItems.length };
}

// ============================================================================
// 管理員通知第一期：即時 Email（Resend）
// - 三個寫入點（新反映 / 報平安待審核 / 活動新報名）寫入 admin_notifications
//   成功後立刻逐封寄信給 ADMIN_NOTIFY_EMAILS（fire-and-forget，失敗只 log、不擋里民 201）
// - 寄件人 ADMIN_NOTIFY_FROM（未設才 fallback onboarding@resend.dev）；
//   Reply-To ADMIN_NOTIFY_REPLY_TO（選填，有設才帶）
// - 無 RESEND_API_KEY 或 ADMIN_NOTIFY_EMAILS：跳過並 log，不報錯（紅點功能照常）
// - 主旨短、摘要不含完整電話（summary 建立當下就沒放電話）、正文附後台連結
// - 不寄：每日簽到、取消報名、幹部操作（標記關懷／暫停／審核）
// ============================================================================

const ADMIN_NOTIFY_FROM_FALLBACK = 'onboarding@resend.dev';
const ADMIN_NOTIFY_ADMIN_URL = 'https://zhengsha.vercel.app/admin.html';
// 通知 ref_table → 後台模組深連結參數（Email 點了直接進對應模組與該筆）
const ADMIN_NOTIFY_REF_MODULES = {
  user_feedback: 'feedback',
  safety_members: 'safety',
  campaign_events: 'events',
  bulletin_posts: 'bulletin',
};

function buildAdminNotifyLink(refTable, refId) {
  const moduleName = ADMIN_NOTIFY_REF_MODULES[refTable];
  if (!moduleName || refId == null || String(refId) === '') return ADMIN_NOTIFY_ADMIN_URL;
  return `${ADMIN_NOTIFY_ADMIN_URL}?module=${moduleName}&id=${encodeURIComponent(refId)}`;
}

function getAdminNotifyEmails() {
  return String(process.env.ADMIN_NOTIFY_EMAILS || '')
    .split(',')
    .map((email) => email.trim())
    .filter(Boolean);
}

async function sendAdminNotifyEmail(title, summary, linkUrl) {
  const resendApiKey = String(process.env.RESEND_API_KEY || '').trim();
  const recipients = getAdminNotifyEmails();

  if (!resendApiKey) {
    console.log('admin notify email skipped: RESEND_API_KEY not set');
    return;
  }
  if (recipients.length === 0) {
    console.log('admin notify email skipped: ADMIN_NOTIFY_EMAILS not set');
    return;
  }

  const brief = String(summary || '').trim().slice(0, 30);
  const subject = brief ? `【幸福正砂】${title}：${brief}` : `【幸福正砂】${title}`;
  const summaryText = String(summary || '').trim() || '（無摘要）';
  const adminUrl = String(linkUrl || '').trim() || ADMIN_NOTIFY_ADMIN_URL;
  const textBody = [`${title}：${summaryText}`, '', `後台連結：${adminUrl}`].join('\n');

  const fromEmail = String(process.env.ADMIN_NOTIFY_FROM || '').trim() || ADMIN_NOTIFY_FROM_FALLBACK;
  const replyTo = String(process.env.ADMIN_NOTIFY_REPLY_TO || '').trim();
  for (const email of recipients) {
    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: fromEmail,
          to: email,
          subject,
          text: textBody,
          ...(replyTo ? { reply_to: replyTo } : {}),
        }),
      });
      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        console.error(`admin notify email send failed for ${email}:`, response.status, errText);
      }
    } catch (err) {
      console.error(`admin notify email send error for ${email}:`, err.message);
    }
  }
}

async function handleSafetyCronRequest(req, res) {
  const auth = checkSafetyCronAuth(req);
  if (!auth.ok) {
    return res.status(auth.status).json({ success: false, message: auth.message });
  }

  if (!supabaseAdmin) {
    return res.status(500).json({ success: false, message: 'Supabase Service Role 尚未完成設定。' });
  }
  if (!lineClient) {
    return res.status(500).json({ success: false, message: 'LINE Messaging API 尚未完成設定。' });
  }

  const type = String((req.params.type ?? req.query.type ?? (req.body && req.body.type)) ?? '').trim();
  if (!SAFETY_CRON_TYPES.has(type)) {
    return res.status(400).json({ success: false, message: 'type 需為 resident 或 admin。' });
  }

  try {
    const today = getTaipeiToday();
    const result =
      type === 'resident'
        ? await runSafetyResidentReminders(today)
        : await runSafetyAdminCareNotifications(today);

    const message =
      type === 'admin' && result.care_count === 0
        ? '當天沒有待關懷名單，未發送通知。'
        : `已完成：嘗試 ${result.attempted} 人，成功 ${result.succeeded} 人，失敗 ${result.failed} 人，略過（今日已發）${result.skipped} 人。`;

    return res.json({
      success: true,
      message,
      data: { type, today, ...result },
    });
  } catch (error) {
    console.error('safety cron failed:', error);
    return res.status(500).json({ success: false, message: '排程通知執行失敗。' });
  }
}

// 路徑式：Vercel Cron 用（Cron 不保留 query string；:type 非法值由 type 驗證擋下）
app.get('/api/cron/safety-reminders/:type', handleSafetyCronRequest);
// query / body 式：本機手動測試用（保留）
app.get('/api/cron/safety-reminders', handleSafetyCronRequest);
app.post('/api/cron/safety-reminders', handleSafetyCronRequest);

app.use((error, req, res, next) => {
  if (error instanceof line.SignatureValidationFailed) {
    console.error('LINE signature validation failed.');
    return res.status(401).send('Invalid LINE signature.');
  }

  if (error instanceof line.JSONParseError) {
    console.error('LINE webhook JSON parse failed.');
    return res.status(400).send('Invalid webhook payload.');
  }

  console.error('Unexpected server error:', error);
  return res.status(500).send('Internal server error.');
});

function normalizeFeedbackPayload(body = {}, authLineUserId = null) {
  const trustedLineUserId = authLineUserId
    ? String(authLineUserId).trim()
    : String(body.line_user_id || '').trim();
  const userName = String(body.user_name || '').trim();
  const phone = String(body.phone || '').trim();
  const category = String(body.category || '').trim();
  const content = String(body.content || '').trim();

  if (!trustedLineUserId || !userName || !phone || !category || !content) {
    return {
      success: false,
      message: '請完整填寫所有欄位後再送出。',
    };
  }

  if (!FEEDBACK_CATEGORIES.has(category)) {
    return {
      success: false,
      message: '反映類別不正確，請重新選擇。',
    };
  }

  if (phone.length > 30 || content.length > 2000 || userName.length > 100) {
    return {
      success: false,
      message: '欄位長度超出限制，請檢查後重新送出。',
    };
  }

  return {
    success: true,
    data: {
      line_user_id: trustedLineUserId,
      user_name: userName,
      phone,
      category,
      content,
    },
  };
}

class AuthError extends Error {
  constructor(message = '身分驗證失敗。') {
    super(message);
    this.name = 'AuthError';
    this.status = 401;
  }
}

function requireNewFeedbackAuth() {
  if (!hasLineLoginChannelId) {
    const missingError = new Error(
      '環境變數 LINE_LOGIN_CHANNEL_ID 尚未設定。請至 LINE Developers 取得 LINE Login 頻道的 Channel ID 後，加入 .env 與 Vercel 環境變數。'
    );
    missingError.code = 'MISSING_LINE_LOGIN_CHANNEL';
    missingError.status = 500;
    throw missingError;
  }
  if (!hasSupabaseServiceRole) {
    const missingError = new Error(
      '環境變數 SUPABASE_SERVICE_ROLE_KEY 尚未設定。請至 Supabase 專案 Dashboard → Project Settings → API → service_role 取得後，加入 .env 與 Vercel 環境變數。'
    );
    missingError.code = 'MISSING_SUPABASE_SERVICE_ROLE';
    missingError.status = 500;
    throw missingError;
  }
}

async function authenticateLineIdentity(req) {
  const authHeader = req.headers && req.headers.authorization;
  if (!authHeader || typeof authHeader !== 'string') {
    throw new AuthError('缺少身分驗證資訊，請重新開啟 LIFF。');
  }

  const headerParts = authHeader.trim().split(/\s+/);
  if (headerParts.length !== 2 || headerParts[0].toLowerCase() !== 'bearer' || !headerParts[1]) {
    throw new AuthError('身分驗證格式錯誤，應為 Authorization: Bearer <LIFF_ID_TOKEN>。');
  }
  const idToken = headerParts[1];

  requireNewFeedbackAuth();

  try {
    const params = new URLSearchParams({
      id_token: idToken,
      client_id: lineLoginChannelId,
    });
    const verifyRes = await fetch(LINE_ID_TOKEN_VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });

    if (!verifyRes.ok) {
      const errorBody = await verifyRes.text().catch(() => '');
      if (verifyRes.status === 400 || verifyRes.status === 401) {
        console.warn('LINE ID token verify failed:', verifyRes.status, errorBody.slice(0, 200));
        throw new AuthError('身分驗證失敗，請重新開啟 LIFF 後再試。');
      }
      console.error('LINE verify endpoint error:', verifyRes.status, errorBody.slice(0, 300));
      const upstreamError = new Error('身分驗證服務暫時無法使用，請稍後再試。');
      upstreamError.status = 502;
      throw upstreamError;
    }

    const payload = await verifyRes.json();
    const sub = payload && typeof payload.sub === 'string' ? payload.sub.trim() : '';
    if (!sub) {
      throw new AuthError('無法解析 LINE 使用者身分，請重新開啟 LIFF。');
    }
    return { lineUserId: sub, tokenPayload: payload };
  } catch (error) {
    if (error instanceof AuthError || (error && error.status)) {
      throw error;
    }
    console.error('LINE identity auth unexpected error:', error);
    const unknownError = new Error('身分驗證時發生錯誤，請稍後再試。');
    unknownError.status = 500;
    throw unknownError;
  }
}

// 管理員專用驗證：先做 LINE ID Token 驗證，再比對 ADMIN_LINE_USER_IDS 白名單
// 非管理員會拋出 ForbiddenError（status 403），與一般 AuthError 區別
class ForbiddenError extends Error {
  constructor(message = '您沒有權限使用此功能。') {
    super(message);
    this.name = 'ForbiddenError';
    this.status = 403;
  }
}

async function requireAdmin(req) {
  const identity = await authenticateLineIdentity(req);
  if (!hasAdminWhitelist) {
    const err = new ForbiddenError('系統尚未設定管理員白名單。');
    throw err;
  }
  if (!isAdminLineUserId(identity.lineUserId)) {
    throw new ForbiddenError('您沒有管理員權限，無法使用此功能。');
  }
  return identity;
}

// ============================================================================
// 管理員通知第一期：admin_notifications 紅點 + 即時 Email
// - 寫入時機僅三類：feedback_new / safety_pending / event_rsvp
// - 寫入失敗只 log，不得擋里民主流程（呼叫端一律不 await、不拋錯）
// - 寫入成功後立刻寄即時 Email（sendAdminNotifyEmail，同樣 fire-and-forget）
// ============================================================================

// fire-and-forget：包一層避免任何通知失敗影響主流程
function insertAdminNotification(type, title, summary, refTable, refId) {
  if (!supabaseAdmin) return;
  supabaseAdmin
    .from('admin_notifications')
    .insert([{ type, title, summary: summary || null, ref_table: refTable || null, ref_id: refId != null ? String(refId) : null }])
    .then(({ error }) => {
      if (error) {
        console.error('admin notification insert failed:', error);
        return;
      }
      // 即時 Email：通知寫入成功後立刻寄（fire-and-forget，失敗只 log、不擋里民 201）
      // 連結帶 module/id 深連結：電腦開 admin.html 直接進該模組該筆、手機自動分流 LIFF 後同樣導向
      sendAdminNotifyEmail(title, summary, buildAdminNotifyLink(refTable, refId)).catch((err) =>
        console.error('admin notify email error:', err)
      );
    })
    .catch((err) => console.error('admin notification insert error:', err));
}

// 摘要不放完整電話（Email 與後台列表同規）
function buildFeedbackNotificationSummary(displayName, content) {
  const name = (displayName || '里民').slice(0, 20);
  const brief = String(content || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  return brief ? `${name}：${brief}` : name;
}

function handleAuthOrServerError(res, error, contextMessage) {
  if (error instanceof AuthError) {
    return res.status(error.status || 401).json({
      success: false,
      message: error.message || '身分驗證失敗。',
    });
  }
  const status = Number(error && error.status) || 500;
  if (status === 500) {
    console.error(contextMessage || 'API failed:', error);
  }
  return res.status(status).json({
    success: false,
    message: error && error.message ? error.message : '伺服器忙碌中，請稍後再試。',
  });
}

function generateUuidSafe() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  const bytes =
    typeof crypto !== 'undefined' && crypto.randomBytes
      ? crypto.randomBytes(16)
      : null;
  if (bytes) {
    const hex = bytes.toString('hex');
    return [
      hex.slice(0, 8),
      hex.slice(8, 12),
      '4' + hex.slice(13, 16),
      hex.slice(16, 20),
      hex.slice(20, 32),
    ].join('-');
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function buildPhotoStoragePath(lineUserId, feedbackGroupId, fileUuid) {
  const safeUser = String(lineUserId).replace(/[^A-Za-z0-9_-]/g, '');
  const safeGroup = String(feedbackGroupId).replace(/[^A-Za-z0-9_-]/g, '');
  const safeFile = String(fileUuid).replace(/[^A-Za-z0-9_-]/g, '');
  return `${safeUser}/${safeGroup}/${safeFile}.webp`;
}

function buildPlatformCoverStoragePath(platformId, fileUuid) {
  const safeId = String(platformId).replace(/[^A-Za-z0-9_-]/g, '');
  const safeFile = String(fileUuid).replace(/[^A-Za-z0-9_-]/g, '');
  return `${safeId}/${safeFile}.webp`;
}

// 為單一服務封面產生 signed read URL；無封面回傳 null
async function getPlatformCoverSignedUrl(coverPath) {
  if (!coverPath || !supabaseAdmin) return null;
  const { data, error } = await supabaseAdmin.storage
    .from(STORAGE_BUCKET_PLATFORM_COVERS)
    .createSignedUrl(coverPath, SIGNED_READ_URL_EXPIRES_IN);
  if (error || !data) {
    console.error('Platform cover signed URL failed:', error);
    return null;
  }
  return data.signedUrl || data.url || null;
}

// ============================================================================
// 活動 helper：路徑建構、signed URL、payload 正規化、通知文案（後端寫死）
// ============================================================================

function buildEventCoverStoragePath(eventId, fileUuid) {
  const safeId = String(eventId).replace(/[^A-Za-z0-9_-]/g, '');
  const safeFile = String(fileUuid).replace(/[^A-Za-z0-9_-]/g, '');
  return `covers/${safeId}/${safeFile}.webp`;
}

function buildEventAlbumStoragePath(eventId, fileUuid) {
  const safeId = String(eventId).replace(/[^A-Za-z0-9_-]/g, '');
  const safeFile = String(fileUuid).replace(/[^A-Za-z0-9_-]/g, '');
  return `albums/${safeId}/${safeFile}.webp`;
}

// 活動封面 signed read URL；無路徑回 null
// 活動列表縮圖 transform：長邊 1080、品質 70（原圖上傳時已壓 maxEdge 1600 WebP；
// 詳情與 lightbox 用原圖，本來就在 1600～1920 帶）
const EVENT_LIST_COVER_TRANSFORM = { width: 1080, quality: 70 };

async function getEventCoverSignedUrl(coverPath, transform = null) {
  if (!coverPath || !supabaseAdmin) return null;
  // 優先 Supabase Storage image transform（縮圖）；專案未開 transform 時自動退回原圖 signed URL
  if (transform) {
    try {
      const { data: thumbData, error: thumbError } = await supabaseAdmin.storage
        .from(STORAGE_BUCKET_EVENT_COVERS)
        .createSignedUrl(coverPath, SIGNED_READ_URL_EXPIRES_IN, { transform });
      if (!thumbError && thumbData) {
        return thumbData.signedUrl || thumbData.url || null;
      }
      console.warn('Event cover transform unavailable, fallback to full-size URL:', thumbError && thumbError.message);
    } catch (err) {
      console.warn('Event cover transform error, fallback to full-size URL:', err.message);
    }
  }
  const { data, error } = await supabaseAdmin.storage
    .from(STORAGE_BUCKET_EVENT_COVERS)
    .createSignedUrl(coverPath, SIGNED_READ_URL_EXPIRES_IN);
  if (error || !data) {
    console.error('Event cover signed URL failed:', error);
    return null;
  }
  return data.signedUrl || data.url || null;
}

// 活動時間解析：datetime-local 的值沒有時區資訊（如 '2026-11-01T11:00'），
// 一律視為台北時間（+08:00）再轉絕對時間；已帶時區（Z 或 +hh:mm）的字串原樣解析。
// 伺服器（Vercel）時區是 UTC，若直接 new Date(naive) 會被當 UTC，存檔即 +8 偏移
function parseEventDateTime(str) {
  const raw = String(str || '').trim();
  if (!raw) return new Date(NaN);
  const hasTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw);
  return new Date(hasTz ? raw : `${raw}+08:00`);
}

// 新增活動 payload 正規化（title、start_at 為必填）
function normalizeEventPayload(body = {}) {
  const title = String(body.title || '').trim();
  const description = String(body.description || '').trim();
  const content = String(body.content || '').trim();
  const location = String(body.location || '').trim();
  const videoUrl = String(body.video_url || '').trim();
  const startAt = String(body.start_at || '').trim();
  const endAt = String(body.end_at || '').trim();

  if (!title) {
    return { success: false, message: '請填寫活動名稱。' };
  }
  if (!startAt || Number.isNaN(parseEventDateTime(startAt).getTime())) {
    return { success: false, message: '請填寫正確的開始時間。' };
  }
  if (endAt && Number.isNaN(parseEventDateTime(endAt).getTime())) {
    return { success: false, message: '結束時間格式不正確。' };
  }
  if (endAt && parseEventDateTime(endAt) <= parseEventDateTime(startAt)) {
    return { success: false, message: '結束時間必須晚於開始時間。' };
  }
  if (title.length > 100) {
    return { success: false, message: '活動名稱過長，請精簡至 100 字內。' };
  }
  if (description.length > 300) {
    return { success: false, message: '列表摘要過長，請精簡至 300 字內。' };
  }
  if (content.length > 5000) {
    return { success: false, message: '說明內容過長，請精簡至 5000 字內。' };
  }
  if (location.length > 200) {
    return { success: false, message: '地點過長，請精簡至 200 字內。' };
  }
  if (videoUrl.length > 500) {
    return { success: false, message: '影片網址過長。' };
  }

  const data = {
    title,
    start_at: parseEventDateTime(startAt).toISOString(),
  };
  if (description) data.description = description;
  if (content) data.content = content;
  if (location) data.location = location;
  if (videoUrl) data.video_url = videoUrl;
  if (endAt) data.end_at = parseEventDateTime(endAt).toISOString();

  return { success: true, data };
}

// 跨輯活動 payload（選擇性欄位都允許）
// existingStartAt：當 body 只含 end_at 但不含 start_at 時，用來對比驗證的現存 start_at（ISO 字串）
function buildEventUpdatePayload(body = {}, existingStartAt = null) {
  const payload = {};

  if (Object.prototype.hasOwnProperty.call(body, 'title')) {
    const title = String(body.title || '').trim();
    if (!title) {
      throw Object.assign(new Error('活動名稱不可為空。'), { status: 400 });
    }
    if (title.length > 100) {
      throw Object.assign(new Error('活動名稱過長，請精簡至 100 字內。'), { status: 400 });
    }
    payload.title = title;
  }

  if (Object.prototype.hasOwnProperty.call(body, 'description')) {
    const description = String(body.description || '').trim();
    if (description.length > 300) {
      throw Object.assign(new Error('列表摘要過長，請精簡至 300 字內。'), { status: 400 });
    }
    payload.description = description || null;
  }

  if (Object.prototype.hasOwnProperty.call(body, 'content')) {
    const content = String(body.content || '').trim();
    if (content.length > 5000) {
      throw Object.assign(new Error('說明內容過長，請精簡至 5000 字內。'), { status: 400 });
    }
    payload.content = content || null;
  }

  if (Object.prototype.hasOwnProperty.call(body, 'start_at')) {
    const startAt = String(body.start_at || '').trim();
    if (!startAt || Number.isNaN(parseEventDateTime(startAt).getTime())) {
      throw Object.assign(new Error('開始時間格式不正確。'), { status: 400 });
    }
    payload.start_at = parseEventDateTime(startAt).toISOString();
  }

  if (Object.prototype.hasOwnProperty.call(body, 'end_at')) {
    const endAt = String(body.end_at || '').trim();
    if (endAt) {
      if (Number.isNaN(parseEventDateTime(endAt).getTime())) {
        throw Object.assign(new Error('結束時間格式不正確。'), { status: 400 });
      }
      // 取得對比用的 start_at：優先使用本次 payload 的，否則用現存值
      const startAtForCompare = payload.start_at || existingStartAt || null;
      if (startAtForCompare && parseEventDateTime(endAt) <= parseEventDateTime(startAtForCompare)) {
        throw Object.assign(new Error('結束時間必須晚於開始時間。'), { status: 400 });
      }
      payload.end_at = parseEventDateTime(endAt).toISOString();
    } else {
      payload.end_at = null;
    }
  }

  if (Object.prototype.hasOwnProperty.call(body, 'location')) {
    const location = String(body.location || '').trim();
    if (location.length > 200) {
      throw Object.assign(new Error('地點過長，請精簡至 200 字內。'), { status: 400 });
    }
    payload.location = location || null;
  }

  if (Object.prototype.hasOwnProperty.call(body, 'video_url')) {
    const videoUrl = String(body.video_url || '').trim();
    if (videoUrl.length > 500) {
      throw Object.assign(new Error('影片網址過長。'), { status: 400 });
    }
    payload.video_url = videoUrl || null;
  }

  if (Object.prototype.hasOwnProperty.call(body, 'is_published')) {
    payload.is_published = Boolean(body.is_published);
  }

  return payload;
}

// 通知文案：提醒已報名者
function buildEventRsvpNotifyText(eventRow) {
  const title = eventRow.title || '活動';
  const startAtStr = formatEventDateTime(eventRow.start_at);
  const location = eventRow.location || '待公佈';
  return [
    `${CANDIDATE_NAME}向您問候：`,
    `您報名的活動「${title}」即將到來！`,
    `時間：${startAtStr}`,
    `地點：${location}`,
    `期待與您相見，請留意當天天候與交通。`,
    `詳情請至 LIFF 活動頁查看：${LIFF_FORM_URL}`,
  ].join('\n');
}

// 通知文案：發送新活動通知（對象：曾使用許願池的里民）
function buildEventNewEventNotifyText(eventRow) {
  const title = eventRow.title || '新活動';
  const startAtStr = formatEventDateTime(eventRow.start_at);
  const location = eventRow.location || '待公佈';
  const description = eventRow.description ? `\n${eventRow.description}` : '';
  return [
    `${CANDIDATE_NAME}向您問候：`,
    `有新活動公告囉！`,
    `${title}${description}`,
    `時間：${startAtStr}`,
    `地點：${location}`,
    `歡迎到 LIFF 活動頁報名參加：${LIFF_FORM_URL}`,
  ].join('\n');
}

// 活動時間顯示格式（YYYY/MM/DD HH:mm，固定台北時區，不隨伺服器時區變動）
// 台灣無日光節約，+8 小時後用 UTC getter 即為台北牆上時間；無時區字串視為台北時間
function formatEventDateTime(isoStr) {
  if (!isoStr) return '待公佈';
  const d = parseEventDateTime(isoStr);
  if (Number.isNaN(d.getTime())) return '待公佈';
  const tpe = new Date(d.getTime() + 8 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${tpe.getUTCFullYear()}/${pad(tpe.getUTCMonth() + 1)}/${pad(tpe.getUTCDate())} ${pad(tpe.getUTCHours())}:${pad(tpe.getUTCMinutes())}`;
}

function buildExcerpt(text, maxLen = 60) {
  const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return cleaned.slice(0, maxLen) + '…';
}

function buildFeedbackInvitation() {
  return `您好！我是正砂社區發展協會的${CANDIDATE_NAME}。如果您有任何建議或需要協助的地方，歡迎點擊下方連結填寫「問題反映」表單，讓我為您服務：${LIFF_FORM_URL}`;
}

// ============================================================================
// 官方帳號好友名單（line_friends）
//   follow   → upsert（來源 '加入好友'；重新加入清 left_at；能抓到 profile 就補名稱）
//   unfollow → 只填 left_at，不刪列
// 失敗只 log，不讓 webhook 500（LINE 會重送）
// ============================================================================

async function recordFriendFollow(lineUserId) {
  if (!lineUserId || !supabaseAdmin) return;
  try {
    let displayName = null;
    let pictureUrl = null;
    if (lineClient) {
      try {
        const profile = await lineClient.getProfile(lineUserId);
        displayName = profile && profile.displayName ? profile.displayName : null;
        pictureUrl = profile && profile.pictureUrl ? profile.pictureUrl : null;
      } catch (profileError) {
        console.warn('friend follow profile fetch failed:', profileError.message);
      }
    }
    const payload = {
      line_user_id: lineUserId,
      joined_at: new Date().toISOString(),
      source: '加入好友',
      left_at: null, // 重新加入好友，清退出時間
    };
    if (displayName) payload.display_name = displayName;
    if (pictureUrl) payload.picture_url = pictureUrl;
    const { error } = await supabaseAdmin
      .from('line_friends')
      .upsert(payload, { onConflict: 'line_user_id' });
    if (error) console.error('friend follow upsert failed:', error);
  } catch (error) {
    console.error('recordFriendFollow failed:', error);
  }
}

async function recordFriendUnfollow(lineUserId) {
  if (!lineUserId || !supabaseAdmin) return;
  try {
    const { error } = await supabaseAdmin
      .from('line_friends')
      .update({ left_at: new Date().toISOString() })
      .eq('line_user_id', lineUserId)
      .is('left_at', null);
    if (error) console.error('friend unfollow update failed:', error);
  } catch (error) {
    console.error('recordFriendUnfollow failed:', error);
  }
}

// 瀏覽紀錄寫入時順手補好友名單（新訪客首次出現時）
//   - 名稱/頭像取自 ID Token 驗證回應的 name/picture（後端已驗證，非前端提供）
//   - ON CONFLICT DO NOTHING：webhook「加入好友」既有列不覆蓋、left_at 不清、來源不動
//   - 失敗只 log，不影響瀏覽紀錄寫入
async function capturePageViewVisitor(lineUserId, tokenPayload) {
  if (!lineUserId || !supabaseAdmin) return;
  try {
    const displayName = tokenPayload && typeof tokenPayload.name === 'string' && tokenPayload.name.trim()
      ? tokenPayload.name.trim()
      : null;
    const pictureUrl = tokenPayload && typeof tokenPayload.picture === 'string' && tokenPayload.picture.trim()
      ? tokenPayload.picture.trim()
      : null;
    const payload = {
      line_user_id: lineUserId,
      joined_at: new Date().toISOString(),
      source: '曾使用頁面',
    };
    if (displayName) payload.display_name = displayName;
    if (pictureUrl) payload.picture_url = pictureUrl;
    const { error } = await supabaseAdmin
      .from('line_friends')
      .upsert(payload, { onConflict: 'line_user_id', ignoreDuplicates: true });
    if (error) console.error('page view visitor capture failed:', error);
  } catch (error) {
    console.error('capturePageViewVisitor failed:', error);
  }
}

// ============================================================================
// 圖文選單動態回覆（rich_menu_contents）
//   圖文選單按鈕送出固定文字（關鍵字）→ RICH_MENU_KEYWORD_TYPES 映射到 type
//   → 查該 type「is_active = true 且 updated_at 最新」一筆，用 reply token 回文字
//   查無資料回「目前尚無最新公告」；失敗只 log，不讓 webhook 500（LINE 會重送）
//   （另有 postback.data 例如 type=garbage 的舊路徑，保留相容但不會被觸發）
// ============================================================================

// 圖文選單按鈕送出的關鍵字 → rich_menu_contents.type（比對前已去前後空白）
// （垃圾車關鍵字已改為路段查詢，見 replyGarbageKeyword；此表僅剩停水停電）
const RICH_MENU_KEYWORD_TYPES = {
  停水停電: 'outage',
};

// 查指定 type「is_active = true 且 updated_at 最新」一筆，組成回覆文字
// 查無資料回「目前尚無最新公告」；查詢失敗只 log（同樣回 fallback 文字）
async function buildRichMenuReplyText(type) {
  let replyText = '目前尚無最新公告';
  if (supabaseAdmin) {
    const { data: row, error } = await supabaseAdmin
      .from('rich_menu_contents')
      .select('title, content')
      .eq('type', type)
      .eq('is_active', true)
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) {
      console.error('rich menu content query failed:', error);
    } else if (row) {
      const content = String(row.content || '').trim();
      const title = String(row.title || '').trim();
      replyText = title ? `${title}\n${content}` : content;
    }
  }

  // LINE 文字訊息上限 2000 字（標題＋內容組合後超過就截斷）
  if (replyText.length > 2000) replyText = replyText.slice(0, 2000);

  return replyText;
}

async function replyRichMenuPostback(event) {
  const data = event.postback && event.postback.data ? String(event.postback.data) : '';
  const type = normalizeRichContentType(new URLSearchParams(data).get('type'));
  if (!type) return null; // 不是本功能的 postback（其他選單動作），靜默略過

  const replyText = await buildRichMenuReplyText(type);
  return lineClient.replyMessage({
    replyToken: event.replyToken,
    messages: [{ type: 'text', text: replyText }],
  });
}

// ============================================================================
// 垃圾車查詢（第七期：改用 Flex Message 圖卡呈現）
//   「垃圾車」→ 路線選擇 Flex 圖卡（單一 bubble、小卡橫向並排同一列；
//               每張卡：路線名＋第一站時間，整卡可點，data = 垃圾車|{路線ID}）
//   「垃圾車|{路線ID}」（postback.data 或直接輸入）→ 該路線清運時刻 Flex 圖卡：
//               只列正砂里清運點（地點左、時間右），依現在時間判斷狀態——
//               尚未發車（黃底標第一站）／清運中（黃底標下一站）／今日已結束（＋下一個清運日時刻）；
//               今天停運／休運 → 顯示下一個清運日的時刻；增班日 → 同卡顯示原趟次＋增班趟次
//   「垃圾車點|{清運點ID}」→ 舊按鈕相容（純文字回覆單點到達時間，第五/六期邏輯不變）
//   失敗只 log，不讓 webhook 500
// ============================================================================

const GARBAGE_KEYWORD = '垃圾車';
const GARBAGE_ROUTE_PATTERN = /^垃圾車\|(\d+)$/;
const GARBAGE_STOP_PATTERN = /^垃圾車點\|(\d+)$/;
// 星期顯示順序：週一 → 週日（GARBAGE_DAY_LABELS 定義在管理 API 區塊，共用）
const GARBAGE_DAY_DISPLAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

// day_of_week 陣列 → 「週一、週四、週五」
function formatGarbageDays(days) {
  const set = new Set(Array.isArray(days) ? days.map(Number) : []);
  return GARBAGE_DAY_DISPLAY_ORDER.filter((d) => set.has(d)).map((d) => GARBAGE_DAY_LABELS[d]).join('、');
}

// 路線顯示名稱（管理端）：「34-1 中正區正榮街」（無 code 只顯示名稱）
function garbageRouteLabel(route) {
  const code = String(route.code || '').trim();
  const name = String(route.name || '').trim();
  return code ? `${code} ${name}` : name;
}

// 里民端路線顯示名稱：別名優先，無則名稱（不帶 code）
function garbageRoutePublicLabel(route) {
  const alias = String((route && route.alias) || '').trim();
  const name = String((route && route.name) || '').trim();
  return alias || name;
}

// 里民端清運點顯示名稱：別名優先，無則名稱
function garbageStopPublicLabel(stop) {
  const alias = String((stop && stop.alias) || '').trim();
  const name = String((stop && stop.name) || '').trim();
  return alias || name || '未命名清運點';
}

// 台北時區今天的星期（0=週日 ... 6=週六），與 garbage_schedules.day_of_week 對齊
function getTaipeiTodayDayOfWeek() {
  const today = getTaipeiToday(); // 'YYYY-MM-DD'
  return new Date(`${today}T00:00:00Z`).getUTCDay();
}

// 台北時區現在時間 'HH:MM'（24 小時制、零補齊，可與 arrival_time 字串比較）
function getTaipeiNowHHMM() {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: SAFETY_TAIPEI_TZ,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date());
}

// 'YYYY-MM-DD' + n 天 → 'YYYY-MM-DD'（以 UTC 計算避免時區偏移）
function addGarbageDays(dateStr, days) {
  const base = new Date(`${dateStr}T00:00:00Z`).getTime();
  return new Date(base + days * 86400000).toISOString().slice(0, 10);
}

// 'YYYY-MM-DD' → '10/30(五)'（月/日＋中文星期，台北時區算出的日期才傳入）
function formatGarbageDateLabel(dateStr) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  const weekday = GARBAGE_DAY_LABELS[d.getUTCDay()].slice(1); // '週五' → '五'
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}(${weekday})`;
}

// 「垃圾車」→ 第一層：路線選擇 Flex Carousel（綠色系圖卡：路線名＋第一站時間＋箭頭，整卡可點）
async function replyGarbageRouteSelection(event) {
  let routes = [];
  let stops = [];
  if (supabaseAdmin) {
    const { data: rows, error } = await supabaseAdmin
      .from('garbage_routes')
      .select('id, name, alias')
      .eq('is_active', true)
      .order('sort_order', { ascending: true })
      .order('id', { ascending: true });
    if (error) console.error('garbage routes query failed:', error);
    routes = rows || [];

    const { data: stopRows, error: stopError } = await supabaseAdmin
      .from('garbage_stops')
      .select('route_id, arrival_time, is_zhengsha')
      .eq('is_active', true)
      .order('sort_order', { ascending: true });
    if (stopError) console.error('garbage stops for routes query failed:', stopError);
    stops = stopRows || [];
  }

  if (routes.length === 0) {
    return lineClient.replyMessage({
      replyToken: event.replyToken,
      messages: [{ type: 'text', text: '目前尚無路段資料' }],
    });
  }

  // 每條路線「正砂里」第一個有到達時間的清運點（無正砂里點則退回全路線第一點；已按 sort_order 升冪）
  const firstTimeByRoute = new Map();
  for (const stop of stops) {
    if (!stop.is_zhengsha) continue;
    const time = String(stop.arrival_time || '').trim().slice(0, 5);
    if (time && !firstTimeByRoute.has(stop.route_id)) firstTimeByRoute.set(stop.route_id, time);
  }
  for (const stop of stops) {
    if (firstTimeByRoute.has(stop.route_id)) continue;
    const time = String(stop.arrival_time || '').trim().slice(0, 5);
    if (time) firstTimeByRoute.set(stop.route_id, time);
  }

  // 直排卡過多會超過單一 bubble 高度，超過 12 條路線退回純文字列表
  if (routes.length > 12) {
    const lines = routes.map((r) => `・${garbageRoutePublicLabel(r)}`);
    return lineClient.replyMessage({
      replyToken: event.replyToken,
      messages: [
        {
          type: 'text',
          text: `請先選擇路線（超過 12 個無法顯示圖卡，請直接輸入：垃圾車|路段編號）\n${lines.join('\n')}`,
        },
      ],
    });
  }

  // 單一 bubble：每路線一張緊湊卡直排（名稱完整一行、第一站下方小字、高度低）
  const routeCards = routes.map((route) => {
    const label = garbageRoutePublicLabel(route);
    const firstTime = firstTimeByRoute.get(route.id) || '—';
    return {
      type: 'box',
      layout: 'vertical',
      spacing: 'xs',
      paddingAll: '8px',
      cornerRadius: 'lg',
      backgroundColor: '#FFFFFF',
      borderColor: '#BBE3CC',
      borderWidth: '1px',
      action: {
        type: 'postback',
        label: `查看${label}清運時間`,
        data: `垃圾車|${route.id}`,
        displayText: `垃圾車 ${label}`,
      },
      contents: [
        {
          type: 'box',
          layout: 'horizontal',
          spacing: 'xs',
          contents: [
            {
              type: 'text',
              text: label,
              size: 'lg',
              weight: 'bold',
              color: '#14532D',
              flex: 1,
              wrap: true,
              gravity: 'center',
            },
            {
              type: 'text',
              text: '›',
              size: 'lg',
              weight: 'bold',
              color: '#16A34A',
              gravity: 'center',
              flex: 0,
            },
          ],
        },
        {
          type: 'text',
          text: `🚚 第一站 ${firstTime}`,
          size: 'xs',
          color: '#166534',
          weight: 'bold',
        },
      ],
    };
  });

  try {
    return await lineClient.replyMessage({
      replyToken: event.replyToken,
      messages: [
        {
          type: 'flex',
          altText: '請選擇垃圾車路線',
          contents: {
            type: 'bubble',
            body: {
              type: 'box',
              layout: 'vertical',
              spacing: 'md',
              paddingAll: '14px',
              backgroundColor: '#E9F5EE',
              contents: [
                {
                  type: 'text',
                  text: '🚚 請選擇垃圾車路線',
                  size: 'sm',
                  weight: 'bold',
                  color: '#14532D',
                },
                {
                  type: 'box',
                  layout: 'vertical',
                  spacing: 'sm',
                  margin: 'sm',
                  contents: routeCards,
                },
              ],
            },
          },
        },
      ],
    });
  } catch (error) {
    // Flex 失敗（如訊息被 LINE 拒絕）退回純文字，避免完全靜默
    console.error('garbage route selection flex reply failed:', error);
    const lines = routes.map((r) => {
      const t = firstTimeByRoute.get(r.id);
      return `・${garbageRoutePublicLabel(r)}${t ? `（第一站 ${t}）` : ''}`;
    });
    return lineClient.replyMessage({
      replyToken: event.replyToken,
      messages: [{ type: 'text', text: `請先選擇路線\n${lines.join('\n')}` }],
    });
  }
}

// 查詢某路線指定日期的特殊日期（kind='off' 停運／kind='extra' 增班），無則 null
async function findGarbageSpecialOnDate(routeId, dateStr) {
  if (!supabaseAdmin) return null;
  const { data: special, error } = await supabaseAdmin
    .from('garbage_special_dates')
    .select('kind, extra_first_time, time_text, location_text, note')
    .eq('route_id', routeId)
    .eq('special_date', dateStr)
    .eq('is_active', true)
    .limit(1)
    .maybeSingle();
  if (error) console.error('garbage special date query failed:', error);
  return special || null;
}

// 今天的特殊日期
async function findGarbageSpecialToday(routeId) {
  return findGarbageSpecialOnDate(routeId, getTaipeiToday());
}

// 'HH:MM' → 分鐘數；格式錯誤回 null
function garbageTimeToMinutes(timeStr) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(timeStr || '').trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

// 推算某清運點的增班到達時間：
//   增班第 i 點時間 = extraFirstTime + (stop.arrival_time − 第一個清運點.arrival_time)
//   （時間間隔與原路線相同；跨日（<00:00 或 ≥24:00）回 null 不顯示）
// routeStops：該路線全部啟用清運點（含 sort_order, arrival_time），已按 sort_order 排序
function computeGarbageExtraArrival(extraFirstTime, routeStops, stopId) {
  const extraFirstMin = garbageTimeToMinutes(extraFirstTime);
  if (extraFirstMin == null) return null;
  const baseStop = routeStops.find((s) => s.arrival_time);
  if (!baseStop) return null;
  const baseMin = garbageTimeToMinutes(baseStop.arrival_time);
  if (baseMin == null) return null;
  const target = routeStops.find((s) => Number(s.id) === Number(stopId));
  if (!target) return null;
  const targetMin = garbageTimeToMinutes(target.arrival_time);
  if (targetMin == null) return null;
  const minutes = extraFirstMin + targetMin - baseMin;
  if (minutes < 0 || minutes >= 1440) return null;
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

// 從 fromDateStr 的隔天起，找最近一個可清運日（非休運日，且非 kind='off' 停運日；
// kind='extra' 增班日當天有清運，可作為最近清運日）
// 回 { date, dayOfWeek, special }（special = 該日特殊日期或 null）；最多找 31 天
async function findNextGarbageCollectionDay(routeId, offDays, fromDateStr, maxDays = 31) {
  const offSpecialSet = new Set();
  const specialMap = new Map();
  if (supabaseAdmin) {
    const endDate = addGarbageDays(fromDateStr, maxDays);
    const { data: rows, error } = await supabaseAdmin
      .from('garbage_special_dates')
      .select('special_date, kind, extra_first_time')
      .eq('route_id', routeId)
      .eq('is_active', true)
      .gt('special_date', fromDateStr)
      .lte('special_date', endDate);
    if (error) console.error('garbage special dates range query failed:', error);
    for (const row of rows || []) {
      const dateKey = String(row.special_date).slice(0, 10);
      specialMap.set(dateKey, row);
      if (row.kind === 'off') offSpecialSet.add(dateKey);
    }
  }
  for (let i = 1; i <= maxDays; i += 1) {
    const date = addGarbageDays(fromDateStr, i);
    if (offSpecialSet.has(date)) continue;
    const dayOfWeek = new Date(`${date}T00:00:00Z`).getUTCDay();
    const special = specialMap.get(date) || null;
    if (offDays.includes(dayOfWeek) && !(special && special.kind === 'extra')) continue;
    return { date, dayOfWeek, special };
  }
  return null;
}

// 依某日全部趟次時間與現在時間（'HH:MM'）判定狀態（純函數）
//   無趟次 → weeklyOff（休運或無時刻）；尚未到最早班次 → notYet；
//   已過最晚班次 → ended；其間 → running（附下一個未到班次時間）
function determineGarbageDayStatus(allTimes, nowHHMM) {
  if (!Array.isArray(allTimes) || allTimes.length === 0) return { status: 'weeklyOff' };
  const firstTime = allTimes.reduce((a, b) => (b < a ? b : a));
  const lastTime = allTimes.reduce((a, b) => (b > a ? b : a));
  if (nowHHMM < firstTime) return { status: 'notYet', firstTime };
  if (nowHHMM >= lastTime) return { status: 'ended', firstTime };
  const nextTime = allTimes.filter((t) => t >= nowHHMM).reduce((a, b) => (b < a ? b : a));
  return { status: 'running', firstTime, nextTime };
}

// 「垃圾車|{路線ID}」→ 第二層：該路線清運時刻 Flex 圖卡（只列正砂里清運點；增班推算與第一站基準仍用全部點）
// 列出清運點（地點左、時間右），依現在時間判斷狀態：
//   今天停運（kind='off'）／休運日（非增班）→ 顯示下一個清運日的時刻
//   尚未發車 → 狀態徽章＋黃底標第一站；清運中 → 黃底標下一站（已過的點時間變淡）
//   全部過了 → 「今日清運已結束」＋下一個清運日的時刻（可為增班日）
//   增班日（kind='extra'）→ 每點同時顯示原趟次（綠）＋增班趟次（琥珀），狀態以全部趟次判定
async function replyGarbageRouteDetail(event, routeId) {
  let route = null;
  if (supabaseAdmin) {
    const { data: row, error } = await supabaseAdmin
      .from('garbage_routes')
      .select('id, name, alias, recycling_days, off_days')
      .eq('id', routeId)
      .eq('is_active', true)
      .maybeSingle();
    if (error) console.error('garbage route query failed:', error);
    route = row || null;
  }

  if (!route) {
    return lineClient.replyMessage({
      replyToken: event.replyToken,
      messages: [{ type: 'text', text: '查無此路段，請重新選擇' }],
    });
  }

  let stops = [];
  if (supabaseAdmin) {
    const { data: rows, error } = await supabaseAdmin
      .from('garbage_stops')
      .select('id, name, alias, arrival_time, is_zhengsha')
      .eq('route_id', route.id)
      .eq('is_active', true)
      .order('sort_order', { ascending: true })
      .order('id', { ascending: true });
    if (error) console.error('garbage stops query failed:', error);
    stops = rows || [];
  }

  // 顯示用：只列正砂里的清運點；增班推算與「第一站」仍以全部清運點為基準
  const displayStops = stops.filter((s) => s.is_zhengsha);

  if (displayStops.length === 0) {
    return lineClient.replyMessage({
      replyToken: event.replyToken,
      messages: [{ type: 'text', text: '此路線目前沒有正砂里清運點' }],
    });
  }

  if (!displayStops.some((s) => String(s.arrival_time || '').trim())) {
    return lineClient.replyMessage({
      replyToken: event.replyToken,
      messages: [{ type: 'text', text: '此路線的正砂里清運點尚未設定到達時間' }],
    });
  }

  const routeLabel = garbageRoutePublicLabel(route);
  const today = getTaipeiToday();
  const todayDayOfWeek = getTaipeiTodayDayOfWeek();
  const offDays = Array.isArray(route.off_days) ? route.off_days.map(Number) : [];
  const recyclingDays = Array.isArray(route.recycling_days) ? route.recycling_days.map(Number) : [];
  const nowHHMM = getTaipeiNowHHMM();

  // 某天每個清運點的趟次時間：原趟次（非休運日且有時間）＋增班趟次（extra 日推算）
  // 顯示只列正砂里點；狀態判定（尚未發車/清運中/已結束）與「第一站」以全部清運點趟次為基準；
  // 增班推算（computeGarbageExtraArrival）也以全部點為基準＝路線第一個有時間的點
  const buildRows = (stopList, dayOfWeek, special) => stopList.map((stop) => {
    const times = [];
    const arrival = String(stop.arrival_time || '').trim().slice(0, 5);
    const isExtraDay = special && special.kind === 'extra';
    if (!offDays.includes(dayOfWeek) && arrival) times.push({ kind: 'original', time: arrival });
    if (isExtraDay) {
      const extraTime = computeGarbageExtraArrival(special.extra_first_time, stops, stop.id);
      if (extraTime) times.push({ kind: 'extra', time: extraTime });
    }
    return { stop, times };
  });

  const specialToday = await findGarbageSpecialToday(route.id);

  // 狀態判定（與第五/六期優先序一致：停運 → 增班/休運 → 尚未發車/清運中/已結束）
  let status = ''; // 'off' | 'weeklyOff' | 'notYet' | 'running' | 'ended'
  let firstTime = null; // 今天路線第一站（全部點，notYet 徽章顯示）
  let zsNextTime = null; // 正砂里下一個未過班次（running 徽章＋黃底標示）
  let nextInfo = null; // findNextGarbageCollectionDay 結果
  let specialTomorrow = null;

  if (specialToday && specialToday.kind !== 'extra') {
    status = 'off';
    nextInfo = await findNextGarbageCollectionDay(route.id, offDays, today);
  } else {
    // 狀態以「全部清運點」趟次判定（路線何時發車/結束）；徽章的下一站另取正砂里未過班次
    const allRows = buildRows(stops, todayDayOfWeek, specialToday);
    const allTimes = allRows.flatMap((r) => r.times.map((t) => t.time));
    const dayStatus = determineGarbageDayStatus(allTimes, nowHHMM);
    status = dayStatus.status;
    firstTime = dayStatus.firstTime || null;
    if (status === 'running') {
      const zsTimes = buildRows(displayStops, todayDayOfWeek, specialToday)
        .flatMap((r) => r.times.map((t) => t.time))
        .filter((t) => t >= nowHHMM)
        .sort();
      zsNextTime = zsTimes[0] || null;
    }
    if (status === 'weeklyOff' || status === 'ended') {
      nextInfo = await findNextGarbageCollectionDay(route.id, offDays, today);
      if (status === 'ended') {
        specialTomorrow = await findGarbageSpecialOnDate(route.id, addGarbageDays(today, 1));
      }
    }
  }

  // 要顯示時刻的目標日：清運中/尚未發車 → 今天；停運/休運/已結束 → 下一個清運日
  const isTodayView = status === 'notYet' || status === 'running';
  if (!isTodayView && !nextInfo) {
    return lineClient.replyMessage({
      replyToken: event.replyToken,
      messages: [{ type: 'text', text: '近期查不到可清運日，請洽里辦詢問' }],
    });
  }

  let targetRows;
  let targetDateLine;
  let targetDayOfWeek;
  if (isTodayView) {
    targetRows = buildRows(displayStops, todayDayOfWeek, specialToday);
    targetDayOfWeek = todayDayOfWeek;
    targetDateLine = `📅 今日 ${formatGarbageDateLabel(today)}`;
  } else {
    targetRows = buildRows(displayStops, nextInfo.dayOfWeek, nextInfo.special);
    targetDayOfWeek = nextInfo.dayOfWeek;
    const extraTag = nextInfo.special && nextInfo.special.kind === 'extra' ? '（增班日）' : '';
    targetDateLine = `📅 下一個清運日 ${formatGarbageDateLabel(nextInfo.date)}${extraTag}`;
  }

  // 黃底標示對象：尚未發車 → 正砂里列表第一個有時間的點；清運中 → 正砂里下一個未過班次所在的點
  let highlightStopId = null;
  if (status === 'notYet') {
    const firstRow = targetRows.find((r) => r.times.length > 0);
    highlightStopId = firstRow ? firstRow.stop.id : null;
  } else if (status === 'running' && zsNextTime) {
    const nextRow = targetRows.find((r) => r.times.some((t) => t.time === zsNextTime));
    highlightStopId = nextRow ? nextRow.stop.id : null;
  }

  // 狀態徽章
  let badge;
  if (status === 'off') {
    const note = String(specialToday.note || '').trim();
    badge = { bg: '#FFE4E6', fg: '#9F1239', text: `⛔ 今天停運${note ? `（${note}）` : ''}` };
  } else if (status === 'weeklyOff') {
    const offText = formatGarbageDays(offDays);
    badge = { bg: '#F3F4F6', fg: '#4B5563', text: `💤 今天休運${offText ? `（休運日：${offText}）` : ''}` };
  } else if (status === 'notYet') {
    badge = { bg: '#FEF3C7', fg: '#92400E', text: `⏳ 尚未發車，第一站 ${firstTime}` };
  } else if (status === 'running') {
    badge = zsNextTime
      ? { bg: '#DCFCE7', fg: '#166534', text: `🚚 清運中，下一站約 ${zsNextTime}` }
      : { bg: '#DCFCE7', fg: '#166534', text: '🚚 清運中（正砂里段已通過）' };
  } else {
    badge = { bg: '#F3F4F6', fg: '#4B5563', text: '✅ 今日清運已結束' };
  }

  // 清運點列表（地點左、時間右；黃底 = 下一站；已過班次時間變淡）
  const stopRowBoxes = targetRows.map((row) => {
    const isHighlight = isTodayView && Number(row.stop.id) === Number(highlightStopId);
    const rowPassed = isTodayView && !isHighlight && row.times.length > 0 && row.times.every((t) => t.time < nowHHMM);
    const nameText = {
      type: 'text',
      text: `${isHighlight ? '▶ ' : ''}${garbageStopPublicLabel(row.stop)}`,
      size: 'sm',
      wrap: true,
      flex: 1,
      gravity: 'center',
      weight: isHighlight ? 'bold' : 'regular',
      color: rowPassed ? '#9CA3AF' : '#1F2937',
    };
    const timeTexts = row.times.length === 0
      ? [{ type: 'text', text: '未定', size: 'sm', color: '#9CA3AF', gravity: 'center', flex: 0 }]
      : row.times.map((t) => ({
          type: 'text',
          text: t.kind === 'extra' ? `增班 ${t.time}` : t.time,
          size: 'sm',
          wrap: true,
          gravity: 'center',
          flex: 0,
          weight: isHighlight ? 'bold' : 'regular',
          color: t.kind === 'extra'
            ? '#B45309'
            : isTodayView && t.time < nowHHMM
              ? '#D1D5DB'
              : '#166534',
        }));
    const rowBox = {
      type: 'box',
      layout: 'horizontal',
      spacing: 'md',
      paddingAll: '6px',
      cornerRadius: 'md',
      contents: [nameText, ...timeTexts],
    };
    if (isHighlight) rowBox.backgroundColor = '#FEF3C7';
    return rowBox;
  });

  const bodyContents = [
    {
      type: 'box',
      layout: 'vertical',
      paddingAll: '10px',
      cornerRadius: 'md',
      backgroundColor: badge.bg,
      contents: [{ type: 'text', text: badge.text, size: 'sm', weight: 'bold', color: badge.fg, wrap: true }],
    },
  ];
  if (status === 'ended' && specialTomorrow && specialTomorrow.kind === 'off') {
    const note = String(specialTomorrow.note || '').trim();
    bodyContents.push({
      type: 'text',
      text: `明天起停運${note ? `（${note}）` : ''}`,
      size: 'xs',
      color: '#9F1239',
      wrap: true,
    });
  }
  const dateLineElement = { type: 'text', text: targetDateLine, size: 'sm', weight: 'bold', color: '#374151' };
  if (status === 'ended') dateLineElement.margin = 'md'; // 「今日清運已結束」徽章與下一個清運日之間多留白
  bodyContents.push(dateLineElement);
  if (recyclingDays.includes(targetDayOfWeek)) {
    bodyContents.push({
      type: 'text',
      text: isTodayView ? '♻️ 今天有資源回收車' : '♻️ 當天有資源回收車',
      size: 'xs',
      color: '#15803D',
    });
  }
  bodyContents.push({
    type: 'box',
    layout: 'vertical',
    spacing: 'xs',
    margin: 'md',
    contents: stopRowBoxes,
  });

  try {
    return await lineClient.replyMessage({
      replyToken: event.replyToken,
      messages: [
        {
          type: 'flex',
          altText: `${routeLabel}清運時間`,
          contents: {
            type: 'bubble',
            header: {
              type: 'box',
              backgroundColor: '#16A34A',
              layout: 'horizontal',
              spacing: 'sm',
              paddingAll: '14px',
              contents: [
                { type: 'text', text: '🚚', size: 'xl', gravity: 'center', flex: 0 },
                {
                  type: 'text',
                  text: routeLabel,
                  size: 'lg',
                  weight: 'bold',
                  color: '#FFFFFF',
                  flex: 1,
                  wrap: true,
                  gravity: 'center',
                },
              ],
            },
            body: {
              type: 'box',
              layout: 'vertical',
              spacing: 'md',
              paddingAll: '20px',
              contents: bodyContents,
            },
            footer: {
              type: 'box',
              layout: 'vertical',
              contents: [
                {
                  type: 'text',
                  text: '時間僅供參考，實際以現場為準',
                  size: 'xs',
                  color: '#B0B7C3',
                  align: 'center',
                  wrap: true,
                },
              ],
            },
          },
        },
      ],
    });
  } catch (error) {
    // Flex 失敗（如訊息被 LINE 拒絕）退回純文字，避免完全靜默
    console.error('garbage route detail flex reply failed:', error);
    const lines = [routeLabel, badge.text];
    if (status === 'ended' && specialTomorrow && specialTomorrow.kind === 'off') {
      const note = String(specialTomorrow.note || '').trim();
      lines.push(`明天起停運${note ? `（${note}）` : ''}`);
    }
    lines.push(targetDateLine);
    if (recyclingDays.includes(targetDayOfWeek)) {
      lines.push(isTodayView ? '♻️ 今天有資源回收車' : '♻️ 當天有資源回收車');
    }
    for (const row of targetRows) {
      const times = row.times.length === 0
        ? '未定'
        : row.times.map((t) => (t.kind === 'extra' ? `增班 ${t.time}` : t.time)).join('／');
      lines.push(`${garbageStopPublicLabel(row.stop)} ${times}`);
    }
    lines.push('時間僅供參考，實際以現場為準');
    let fallbackText = lines.join('\n');
    if (fallbackText.length > 2000) fallbackText = fallbackText.slice(0, 2000);
    return lineClient.replyMessage({
      replyToken: event.replyToken,
      messages: [{ type: 'text', text: fallbackText }],
    });
  }
}

// 「垃圾車點|{清運點ID}」→ 舊按鈕相容（第七期改 Flex 圖卡後不再產生此指令，
// 但里民對話紀錄中的舊 Quick Reply 按鈕仍可點）：純文字回覆該清運點到達時間（第五/六期邏輯不變）
// 優先序：今天特殊日期（停運 → 告知停運＋最近清運日；增班 → 原趟次＋增班趟次）→
//   休運日 → 清運中（今天日期＋到達時間）→ 已結束（明天停運則「明天起停運」，
//   否則「正砂里今日清運已結束」，＋最近清運日；最近清運日可為增班日）
async function replyGarbageStopDetail(event, stopId) {
  let stop = null;
  if (supabaseAdmin) {
    const { data: row, error } = await supabaseAdmin
      .from('garbage_stops')
      .select('id, route_id, name, alias, arrival_time')
      .eq('id', stopId)
      .eq('is_active', true)
      .maybeSingle();
    if (error) console.error('garbage stop query failed:', error);
    stop = row || null;
  }

  if (!stop) {
    return lineClient.replyMessage({
      replyToken: event.replyToken,
      messages: [{ type: 'text', text: '查無此清運點，請重新選擇' }],
    });
  }

  let route = null;
  if (supabaseAdmin) {
    const { data: row, error } = await supabaseAdmin
      .from('garbage_routes')
      .select('id, name, alias, recycling_days, off_days')
      .eq('id', stop.route_id)
      .maybeSingle();
    if (error) console.error('garbage route query failed:', error);
    route = row || null;
  }

  const stopLabel = garbageStopPublicLabel(stop);
  const arrivalTime = String(stop.arrival_time || '').trim();
  const today = getTaipeiToday();
  const todayDayOfWeek = getTaipeiTodayDayOfWeek();
  const offDays = route && Array.isArray(route.off_days) ? route.off_days.map(Number) : [];
  const recyclingDays = route && Array.isArray(route.recycling_days) ? route.recycling_days.map(Number) : [];

  // 該路線全部啟用清運點（按 sort_order；增班時間推算與結束判斷共用）
  let routeStops = [];
  if (route && supabaseAdmin) {
    const { data: rows, error } = await supabaseAdmin
      .from('garbage_stops')
      .select('id, arrival_time, is_zhengsha')
      .eq('route_id', route.id)
      .eq('is_active', true)
      .order('sort_order', { ascending: true });
    if (error) console.error('garbage route stops query failed:', error);
    routeStops = rows || [];
  }

  // 某日期該清運點的趟次：原趟次（非休運日且有時間；增班日加「原趟次」標記）＋
  // 增班趟次（特殊日期 kind='extra'，依原路線時間間隔推算）
  const buildTrips = (dayOfWeek, special) => {
    const trips = [];
    const isExtraDay = special && special.kind === 'extra';
    if (!offDays.includes(dayOfWeek) && arrivalTime) {
      trips.push({ label: isExtraDay ? '原趟次' : null, time: arrivalTime });
    }
    if (isExtraDay) {
      const extraTime = computeGarbageExtraArrival(special.extra_first_time, routeStops, stop.id);
      if (extraTime) trips.push({ label: '增班趟次', time: extraTime });
    }
    return trips;
  };

  // 到達時間區塊：日期星期 → 清運點 → 各趟次 →（回收日註記）
  const buildArrivalLines = (dateStr, dayOfWeek, special, isToday) => {
    const trips = buildTrips(dayOfWeek, special);
    const lines = [formatGarbageDateLabel(dateStr), stopLabel];
    for (const trip of trips) {
      lines.push(trip.label ? `${trip.label} 約 ${trip.time} 到` : `約 ${trip.time} 到`);
    }
    if (recyclingDays.includes(dayOfWeek)) {
      lines.push(isToday ? '♻ 今天有資源回收車' : '♻ 當天有資源回收車');
    }
    return lines;
  };

  const replyLines = (lines) => {
    let replyText = lines.join('\n');
    if (replyText.length > 2000) replyText = replyText.slice(0, 2000);
    return lineClient.replyMessage({
      replyToken: event.replyToken,
      messages: [{ type: 'text', text: replyText }],
    });
  };

  // 1. 今天特殊日期
  const specialToday = route ? await findGarbageSpecialToday(route.id) : null;

  // 1a. 停運（優先於一般休運日）：告知停運＋最近清運日
  if (specialToday && specialToday.kind !== 'extra') {
    const note = String(specialToday.note || '').trim();
    const lines = [`今天停運${note ? `（${note}）` : ''}`];
    const next = await findNextGarbageCollectionDay(route.id, offDays, today);
    if (next) lines.push(...buildArrivalLines(next.date, next.dayOfWeek, next.special, false));
    else lines.push(stopLabel);
    return replyLines(lines);
  }

  const nowHHMM = getTaipeiNowHHMM();

  // 1b. 增班日（優先於休運日檢查）：顯示今天原趟次＋增班趟次；全部過了才進「已結束」
  if (specialToday && specialToday.kind === 'extra') {
    const trips = buildTrips(todayDayOfWeek, specialToday);
    const allPassed = trips.length > 0 && trips.every((t) => t.time < nowHHMM);
    if (!allPassed) {
      return replyLines(buildArrivalLines(today, todayDayOfWeek, specialToday, true));
    }
  } else {
    // 2. 休運日（無特殊日期；維持原回覆）
    if (offDays.includes(todayDayOfWeek)) {
      const offText = formatGarbageDays(offDays);
      return lineClient.replyMessage({
        replyToken: event.replyToken,
        messages: [{ type: 'text', text: `${stopLabel}\n今天休運${offText ? `（休運日：${offText}）` : ''}` }],
      });
    }

    // 3. 正常清運日：判斷正砂里清運是否已全部結束
    //    （該路線所有 is_zhengsha 且啟用的清運點，arrival_time 都早於現在；無到達時間的點不算已過）
    const zsRows = routeStops.filter((s) => s.is_zhengsha);
    const ended =
      zsRows.length > 0 &&
      zsRows.every((s) => {
        const t = String(s.arrival_time || '').trim().slice(0, 5);
        return t && t < nowHHMM;
      });

    // 3a. 清運中：今天日期星期＋到達時間
    if (!ended) {
      return replyLines(buildArrivalLines(today, todayDayOfWeek, null, true));
    }
  }

  // 3b. 已結束（正常日全部過了，或增班日全部趟次過了）：
  //     明天停運 → 「明天起停運」；否則「正砂里今日清運已結束」＋最近清運日（可為增班日）
  const tomorrow = addGarbageDays(today, 1);
  const specialTomorrow = route ? await findGarbageSpecialOnDate(route.id, tomorrow) : null;
  const lines = [];
  if (specialTomorrow && specialTomorrow.kind === 'off') {
    const note = String(specialTomorrow.note || '').trim();
    lines.push(`明天起停運${note ? `（${note}）` : ''}`);
  } else {
    lines.push('正砂里今日清運已結束');
  }
  const next = route ? await findNextGarbageCollectionDay(route.id, offDays, today) : null;
  if (next) lines.push(...buildArrivalLines(next.date, next.dayOfWeek, next.special, false));
  else lines.push(stopLabel);
  return replyLines(lines);
}

// 垃圾車指令統一入口：incomingText 可為使用者輸入的文字或 postback.data
// 回 null 表示不是本功能的指令
async function replyGarbageKeyword(event, incomingText) {
  if (incomingText === GARBAGE_KEYWORD) {
    return replyGarbageRouteSelection(event);
  }
  const routeMatch = GARBAGE_ROUTE_PATTERN.exec(incomingText);
  if (routeMatch) {
    return replyGarbageRouteDetail(event, Number.parseInt(routeMatch[1], 10));
  }
  const stopMatch = GARBAGE_STOP_PATTERN.exec(incomingText);
  if (stopMatch) {
    return replyGarbageStopDetail(event, Number.parseInt(stopMatch[1], 10));
  }
  return null;
}

// ============================================================================
// 停水查詢（台灣自來水公司開放資料：data.gov.tw/dataset/6050，JSON）
//   - 關鍵字「停水」→ 第一層：影響基隆市中正區的停水案件列表（Flex，藍色系）
//   - 「停水|{案件編號}」→ 第二層：單筆案件詳細（Flex，藍色系）
//   - 開放資料非即時：每次查詢檢查快取超過 1 小時才重新抓取；抓取失敗沿用過期快取
// ============================================================================

const WATER_OUTAGE_KEYWORD = '停水';
const WATER_OUTAGE_CASE_PATTERN = /^停水\|(\d+)$/;
const WATER_OUTAGE_API_URL = 'https://web.water.gov.tw/wateroffapi/openData/export/json';
const WATER_OUTAGE_CACHE_TTL_MS = 60 * 60 * 1000;
const WATER_OUTAGE_FETCH_TIMEOUT_MS = 12 * 1000;

let waterOutageCache = { fetchedAt: 0, items: [] };

// 台水日期字串（"2026-11-12 23:00:00"，台北時間）→ Date；無法解析回 null
function parseWaterDateTime(value) {
  const raw = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(raw)) return null;
  return new Date(`${raw.slice(0, 16).replace(' ', 'T')}+08:00`);
}

// Date → "11/12(週四) 23:00"（台北時間）；無效回 fallback 原字串
function formatWaterDateTime(date, fallback) {
  if (!date || Number.isNaN(date.getTime())) return String(fallback || '未定');
  const label = GARBAGE_DAY_LABELS[date.getDay()];
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mi = String(date.getMinutes()).padStart(2, '0');
  return `${mm}/${dd}(${label}) ${hh}:${mi}`;
}

// 抓取台水停水開放資料，篩選「影響縣市含基隆＋影響行政區含中正區」，
// 依開始時間升冪；快取 1 小時，抓取失敗沿用過期快取（有快取時）
async function getZhongzhengWaterOutageCases() {
  const now = Date.now();
  if (waterOutageCache.fetchedAt > 0 && now - waterOutageCache.fetchedAt < WATER_OUTAGE_CACHE_TTL_MS) {
    return waterOutageCache.items;
  }
  try {
    const res = await fetch(WATER_OUTAGE_API_URL, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(WATER_OUTAGE_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = JSON.parse(await res.text());
    if (!Array.isArray(data)) throw new Error('非預期格式');
    const items = data
      .filter(
        (row) =>
          String(row['影響縣市'] || '').includes('基隆') &&
          String(row['影響行政區'] || '').includes('中正區')
      )
      .map((row) => ({
        caseNo: String(row['案件編號'] || '').trim(),
        branch: String(row['區處'] || '').trim(),
        office: String(row['場所'] || '').trim(),
        phone: String(row['連絡電話'] || '').trim(),
        startAt: parseWaterDateTime(row['案件日期時間']),
        startRaw: String(row['案件日期時間'] || '').trim(),
        endAt: parseWaterDateTime(row['恢復日期時間']),
        endRaw: String(row['恢復日期時間'] || '').trim(),
        type: String(row['案件類型'] || '').trim(),
        households: String(row['影響戶數'] || '').replace(/^null$/, '').replace(/^0$/, '').trim(),
        area: String(row['停水地區'] || '').replace(/^[^市縣]+[市縣]\//, '').replace(/^null$/, '').trim(),
        reason: String(row['停水原因'] || '').replace(/^\[/, '').replace(/\]$/, '').trim(),
      }))
      .filter((item) => item.caseNo)
      .sort(
        (a, b) =>
          (a.startAt ? a.startAt.getTime() : Infinity) -
          (b.startAt ? b.startAt.getTime() : Infinity)
      );
    waterOutageCache = { fetchedAt: now, items };
    return items;
  } catch (error) {
    console.error('water outage fetch failed:', error);
    if (waterOutageCache.fetchedAt > 0) return waterOutageCache.items;
    throw error;
  }
}

// 停水案件狀態徽章（依台北現在時間 vs 停水/恢復時間；已結束的案件列表已過濾，不再出現「已恢復」）
function getWaterOutageBadge(item, nowTs) {
  if (!item.startAt || !item.endAt) return null;
  if (nowTs < item.startAt.getTime()) return { bg: '#FEF3C7', fg: '#92400E', text: '⏳ 即將停水' };
  if (nowTs < item.endAt.getTime()) return { bg: '#FEE2E2', fg: '#991B1B', text: '💧 停水中' };
  return null;
}

// 第二層：單筆停水案件詳細（Flex，藍色系）
async function replyWaterOutageDetail(event, caseNo) {
  const items = await getZhongzhengWaterOutageCases();
  const item = items.find((c) => c.caseNo === caseNo);
  if (!item) {
    return lineClient.replyMessage({
      replyToken: event.replyToken,
      messages: [{ type: 'text', text: '查無此停水案件，請重新輸入「停水」查看最新公告。' }],
    });
  }

  const badge = getWaterOutageBadge(item, Date.now());
  const rows = [
    ['停水時間', formatWaterDateTime(item.startAt, item.startRaw)],
    ['預計恢復', formatWaterDateTime(item.endAt, item.endRaw)],
    ['停水地區', item.area || '詳見台水公告'],
    ['停水原因', item.reason || '—'],
    ['影響戶數', item.households ? `${item.households} 戶` : '—'],
    ['聯絡電話', item.phone ? `${item.phone}（${item.office || item.branch}）` : '—'],
  ];

  const bodyContents = [];
  if (badge) {
    bodyContents.push({
      type: 'box',
      layout: 'vertical',
      paddingAll: '8px',
      cornerRadius: 'md',
      backgroundColor: badge.bg,
      contents: [
        { type: 'text', text: badge.text, size: 'sm', weight: 'bold', color: badge.fg, wrap: true },
      ],
    });
  }
  bodyContents.push({
    type: 'box',
    layout: 'vertical',
    spacing: 'md',
    margin: 'md',
    contents: rows.map(([label, value]) => ({
      type: 'box',
      layout: 'horizontal',
      spacing: 'sm',
      contents: [
        { type: 'text', text: label, size: 'sm', color: '#64748B', flex: 0, gravity: 'top' },
        { type: 'text', text: value, size: 'sm', color: '#1F2937', flex: 1, wrap: true, gravity: 'top' },
      ],
    })),
  });

  try {
    return await lineClient.replyMessage({
      replyToken: event.replyToken,
      messages: [
        {
          type: 'flex',
          altText: '停水公告詳細',
          contents: {
            type: 'bubble',
            header: {
              type: 'box',
              backgroundColor: '#2563EB',
              layout: 'horizontal',
              spacing: 'sm',
              paddingAll: '14px',
              contents: [
                { type: 'text', text: '💧', size: 'xl', gravity: 'center', flex: 0 },
                {
                  type: 'text',
                  text: '基隆市中正區停水公告',
                  size: 'lg',
                  weight: 'bold',
                  color: '#FFFFFF',
                  flex: 1,
                  wrap: true,
                  gravity: 'center',
                },
              ],
            },
            body: {
              type: 'box',
              layout: 'vertical',
              spacing: 'md',
              paddingAll: '20px',
              contents: bodyContents,
            },
            footer: {
              type: 'box',
              layout: 'vertical',
              contents: [
                {
                  type: 'text',
                  text: '資料來源：台灣自來水公司（非即時更新）',
                  size: 'xs',
                  color: '#B0B7C3',
                  align: 'center',
                  wrap: true,
                },
              ],
            },
          },
        },
      ],
    });
  } catch (error) {
    // Flex 失敗退回純文字，避免完全靜默
    console.error('water outage detail flex reply failed:', error);
    const lines = ['基隆市中正區停水公告'];
    if (badge) lines.push(badge.text);
    rows.forEach(([label, value]) => lines.push(`${label}：${value}`));
    lines.push('資料來源：台灣自來水公司（非即時更新）');
    return lineClient.replyMessage({
      replyToken: event.replyToken,
      messages: [{ type: 'text', text: lines.join('\n') }],
    });
  }
}

// 停水關鍵字分流：「停水」→ 列表；「停水|{案件編號}」→ 詳細
async function replyWaterOutageKeyword(event, incomingText) {
  if (incomingText === WATER_OUTAGE_KEYWORD) {
    let items;
    let allItems;
    try {
      allItems = await getZhongzhengWaterOutageCases();
    } catch (error) {
      return lineClient.replyMessage({
        replyToken: event.replyToken,
        messages: [{ type: 'text', text: '停水資料查詢失敗，請稍後再試。' }],
      });
    }

    // 只保留「結束時間 ≥ 現在」（台北時區）的案件——已結束（結束時間 < 現在）不顯示
    const nowFilterTs = Date.now();
    items = allItems.filter(
      (item) => !item.endAt || item.endAt.getTime() >= nowFilterTs
    );

    if (items.length === 0) {
      // 0 案也回 Flex（藍色系）：標題＋說明＋資料來源
      try {
        return await lineClient.replyMessage({
          replyToken: event.replyToken,
          messages: [
            {
              type: 'flex',
              altText: '目前沒有停水公告',
              contents: {
                type: 'bubble',
                body: {
                  type: 'box',
                  layout: 'vertical',
                  spacing: 'sm',
                  paddingAll: '20px',
                  contents: [
                    { type: 'text', text: '💧', size: 'xxl', gravity: 'center' },
                    {
                      type: 'text',
                      text: '目前沒有停水公告',
                      size: 'lg',
                      weight: 'bold',
                      color: '#1E3A8A',
                      margin: 'md',
                    },
                    {
                      type: 'text',
                      text: '目前基隆市中正區沒有停水公告。',
                      size: 'sm',
                      color: '#475569',
                      margin: 'sm',
                      wrap: true,
                    },
                  ],
                },
                footer: {
                  type: 'box',
                  layout: 'vertical',
                  contents: [
                    {
                      type: 'text',
                      text: '資料來源：台灣自來水公司（每日更新，非即時）',
                      size: 'xs',
                      color: '#B0B7C3',
                      align: 'center',
                      wrap: true,
                    },
                  ],
                },
              },
            },
          ],
        });
      } catch (error) {
        // Flex 失敗退回純文字，避免完全靜默
        console.error('water outage empty flex reply failed:', error);
        return lineClient.replyMessage({
          replyToken: event.replyToken,
          messages: [
            {
              type: 'text',
              text: '目前基隆市中正區沒有停水公告。\n\n資料來源：台灣自來水公司（每日更新，非即時）',
            },
          ],
        });
      }
    }

    const buildCardLines = (item) => {
      const time = `${formatWaterDateTime(item.startAt, item.startRaw)} ～ ${formatWaterDateTime(item.endAt, item.endRaw)}`;
      return `・${time}\n　${item.area || '中正區'}`;
    };

    // 案件過多超過單一 bubble 高度，退回純文字列表
    if (items.length > 12) {
      return lineClient.replyMessage({
        replyToken: event.replyToken,
        messages: [
          {
            type: 'text',
            text: `基隆市中正區停水公告（${items.length} 筆）\n${items.map(buildCardLines).join('\n')}\n\n資料來源：台灣自來水公司（非即時更新）`,
          },
        ],
      });
    }

    const nowTs = Date.now();
    const cards = items.map((item) => {
      const badge = getWaterOutageBadge(item, nowTs);
      const timeText = `${formatWaterDateTime(item.startAt, item.startRaw)} ～ ${formatWaterDateTime(item.endAt, item.endRaw)}`;
      const areaText = `${badge ? `${badge.text}｜` : ''}${item.area || '中正區'}`;
      return {
        type: 'box',
        layout: 'vertical',
        spacing: 'xs',
        paddingAll: '8px',
        cornerRadius: 'lg',
        backgroundColor: '#FFFFFF',
        borderColor: '#BFDBFE',
        borderWidth: '1px',
        action: {
          type: 'postback',
          label: '查看停水詳細',
          data: `停水|${item.caseNo}`,
          displayText: `停水 ${item.startAt ? formatWaterDateTime(item.startAt).slice(0, 5) : item.caseNo}`,
        },
        contents: [
          {
            type: 'box',
            layout: 'horizontal',
            spacing: 'xs',
            contents: [
              {
                type: 'text',
                text: timeText,
                size: 'md',
                weight: 'bold',
                color: '#1E40AF',
                flex: 1,
                wrap: true,
                gravity: 'center',
              },
              { type: 'text', text: '›', size: 'md', weight: 'bold', color: '#2563EB', gravity: 'center', flex: 0 },
            ],
          },
          { type: 'text', text: `💧 ${areaText}`, size: 'xs', color: '#475569', wrap: true },
          { type: 'text', text: '點擊查看詳細停水資訊', size: 'xs', color: '#94A3B8', wrap: true },
        ],
      };
    });

    try {
      return await lineClient.replyMessage({
        replyToken: event.replyToken,
        messages: [
          {
            type: 'flex',
            altText: '基隆市中正區停水公告',
            contents: {
              type: 'bubble',
              body: {
                type: 'box',
                layout: 'vertical',
                spacing: 'md',
                paddingAll: '14px',
                backgroundColor: '#EFF6FF',
                contents: [
                  {
                    type: 'text',
                    text: '💧 基隆市中正區停水公告',
                    size: 'sm',
                    weight: 'bold',
                    color: '#1E3A8A',
                  },
                  {
                    type: 'box',
                    layout: 'vertical',
                    spacing: 'sm',
                    margin: 'sm',
                    contents: cards,
                  },
                ],
              },
              footer: {
                type: 'box',
                layout: 'vertical',
                contents: [
                  {
                    type: 'text',
                    text: '資料來源：台灣自來水公司（非即時更新）',
                    size: 'xs',
                    color: '#B0B7C3',
                    align: 'center',
                    wrap: true,
                  },
                ],
              },
            },
          },
        ],
      });
    } catch (error) {
      // Flex 失敗退回純文字，避免完全靜默
      console.error('water outage list flex reply failed:', error);
      return lineClient.replyMessage({
        replyToken: event.replyToken,
        messages: [
          {
            type: 'text',
            text: `基隆市中正區停水公告\n${items.map(buildCardLines).join('\n')}\n\n資料來源：台灣自來水公司（非即時更新）`,
          },
        ],
      });
    }
  }

  const caseMatch = WATER_OUTAGE_CASE_PATTERN.exec(incomingText);
  if (caseMatch) {
    return replyWaterOutageDetail(event, caseMatch[1]);
  }
  return null;
}

async function handleEvent(event) {
  // 好友名單：follow / unfollow 先落庫（不回訊息；失敗只 log）
  if (event.type === 'follow') {
    await recordFriendFollow(event.source && event.source.userId);
    return null;
  }
  if (event.type === 'unfollow') {
    await recordFriendUnfollow(event.source && event.source.userId);
    return null;
  }

  if (!lineClient) {
    console.warn('LINE credentials are not configured yet. Webhook event skipped.');
    return null;
  }

  // 垃圾車（postback）：Flex 圖卡點擊 data = 「垃圾車|{路線ID}」；「垃圾車點|{清運點ID}」為舊按鈕相容（失敗只 log，不影響其他 postback）
  if (event.type === 'postback') {
    const postbackData = event.postback && event.postback.data ? String(event.postback.data).trim() : '';
    if (postbackData) {
      try {
        const garbageReply = await replyGarbageKeyword(event, postbackData);
        if (garbageReply) return garbageReply;
      } catch (error) {
        console.error('garbage postback reply failed:', error);
        return null;
      }
      // 停水（postback）：Flex 圖卡點擊 data = 「停水|{案件編號}」（失敗只 log）
      try {
        const waterReply = await replyWaterOutageKeyword(event, postbackData);
        if (waterReply) return waterReply;
      } catch (error) {
        console.error('water outage postback reply failed:', error);
        return null;
      }
    }
  }

  // 圖文選單動態回覆：postback（失敗只 log，不影響其他事件）
  if (event.type === 'postback') {
    try {
      return await replyRichMenuPostback(event);
    } catch (error) {
      console.error('rich menu postback failed:', error);
      return null;
    }
  }

  if (event.type !== 'message' || event.message.type !== 'text') {
    return null;
  }

  const incomingText = event.message.text.trim();

  // 垃圾車查詢（兩層選擇）：「垃圾車」選路線 →「垃圾車|{路線ID}」選清運點 →「垃圾車點|{清運點ID}」查到達時間
  // 按鈕走 postback，這裡保留直接輸入指令的相容路徑（失敗只 log，不影響其他關鍵字）
  try {
    const garbageReply = await replyGarbageKeyword(event, incomingText);
    if (garbageReply) return garbageReply;
  } catch (error) {
    console.error('garbage keyword reply failed:', error);
    return null;
  }

  // 停水查詢（兩層選擇）：「停水」列表 →「停水|{案件編號}」詳細
  // 按鈕走 postback，這裡保留直接輸入指令的相容路徑（失敗只 log，不影響其他關鍵字）
  try {
    const waterReply = await replyWaterOutageKeyword(event, incomingText);
    if (waterReply) return waterReply;
  } catch (error) {
    console.error('water outage keyword reply failed:', error);
    return null;
  }

  // 圖文選單動態回覆：關鍵字（選單按鈕送出固定文字；失敗只 log，不影響其他關鍵字）
  const richMenuType = RICH_MENU_KEYWORD_TYPES[incomingText];
  if (richMenuType) {
    try {
      const replyText = await buildRichMenuReplyText(richMenuType);
      return await lineClient.replyMessage({
        replyToken: event.replyToken,
        messages: [{ type: 'text', text: replyText }],
      });
    } catch (error) {
      console.error('rich menu keyword reply failed:', error);
      return null;
    }
  }

  const specialCommandResponses = {
    ping: '系統正常運作中，歡迎隨時傳訊給我。',
    表單: buildFeedbackInvitation(),
    許願池: buildFeedbackInvitation(),
    找里長: buildFeedbackInvitation(),
    有事找里長: buildFeedbackInvitation(),
  };

  const replyText = specialCommandResponses[incomingText] || buildFeedbackInvitation();

  return lineClient.replyMessage({
    replyToken: event.replyToken,
    messages: [
      {
        type: 'text',
        text: replyText,
      },
    ],
  });
}

async function verifySupabaseConnection() {
  if (!supabaseAdmin) {
    console.warn(
      'Supabase credentials are still placeholders. Client initialization check skipped.'
    );
    return;
  }

  try {
    const { error, count } = await supabaseAdmin
      .from('user_feedback')
      .select('*', { count: 'exact', head: true });

    if (error) {
      console.warn('Supabase connected, but user_feedback query returned:', error.message);
      return;
    }

    console.log(`Supabase connection OK. user_feedback row count: ${count ?? 0}`);
  } catch (error) {
    console.error('Supabase connection test failed:', error.message);
  }
}

async function incrementPlatformAgreeCount(platformId) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { data: currentRow, error: fetchError } = await supabaseAdmin
      .from('campaign_platforms')
      .select('id, agree_count')
      .eq('id', platformId)
      .single();

    if (fetchError) {
      if (fetchError.code === 'PGRST116') {
        const notFoundError = new Error('Platform not found');
        notFoundError.code = 'NOT_FOUND';
        throw notFoundError;
      }

      throw fetchError;
    }

    const currentCount = Number(currentRow.agree_count) || 0;
    const nextCount = currentCount + 1;
    const { data: updatedRow, error: updateError } = await supabaseAdmin
      .from('campaign_platforms')
      .update({ agree_count: nextCount })
      .eq('id', platformId)
      .eq('agree_count', currentCount)
      .select('id, agree_count')
      .single();

    if (!updateError && updatedRow) {
      return updatedRow;
    }

    if (updateError && updateError.code === 'PGRST116') {
      continue;
    }

    throw updateError;
  }

  throw new Error('Failed to update agree count after retries');
}

app.locals.runtimeConfig = {
  PORT,
  LIFF_FORM_URL,
  LIFF_ID,
  hasLineCredentials,
  hasSupabaseCredentials,
  verifySupabaseConnection,
};

module.exports = app;
