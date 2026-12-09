# HANDOVER.md
正砂里里長候選人 LIFF 應用 — 專案交接說明

> 任何新的開發者（人或 AI）請先完整閱讀本文件，再開始修改程式。  
> 以本文件與 GitHub 程式碼為準，不要依對話記憶自行假設。

> **術語對照（2026-09-13 起）**：裡民端「許願池」對外顯示名稱已改為**「有事找里長」**（分段「我要反映／我的案件」、管理端模組名「反映管理」、列表欄位「反映內容」、行程通知按鈕「通知曾反映過的里民」）。**對內代號不變**：API 路徑（`/api/feedback` 等）、資料表（`user_feedback`）、deep-link `?tab=wish`、Storage bucket `wish-photos` 全部保留。本文件中「許願／許願池／wish」字樣一律指同一模組。LINE webhook 關鍵字新增「找里長」「有事找里長」，舊「許願池」「表單」保留。

---

## 1. 專案是什麼

這是基隆市中正區「正砂里」里長候選人（曾思容）的 LINE LIFF 應用。

目標：
- 競選期間：政見、候選人介紹、行程、里民許願
- 當選後：可延伸為里民服務系統（許願追蹤、公告等）

目前網址部署於 Vercel（zhengsha.vercel.app）。

---

## 2. 技術棧

| 層級 | 技術 |
|------|------|
| 前端 | 單一主要檔案 `public/liff.html`（LINE LIFF） |
| 後端 | `app.js`（Node.js） |
| 資料庫 | Supabase Postgres |
| 檔案儲存 | Supabase Storage（private bucket: `wish-photos`、`platform-covers`、`event-covers`） |
| 身分驗證 | LINE LIFF ID Token（後端驗證） |
| 管理員驗證 | LINE 白名單（環境變數 `ADMIN_LINE_USER_IDS`） |
| 部署 | GitHub → Vercel 自動部署 |

---

## 3. 目前已完成的功能

> **⚠️ 2026-12-02 文案改版（僅顯示文字，未動任何 API／資料表／路由／tab 代碼）**：應用由競選定位改為協會定位——「正砂里長候選人曾思容」→「正砂社區發展協會」、「核心政見」→「服務項目」、「有事找里長」→「問題反映」、「競選行程」→「活動報名」、「候選人介紹」→「社區公佈欄」；底部導覽順序改為 **服務項目→問題反映→活動報名→社區公佈欄**（tab 為純 data-attribute 驅動，DOM 重排無邏輯影響）；同步範圍＝liff.html（啟動頁/各頁標題/底部 Tab/按鈕/空狀態/toast/aria-label/盾牌管理視圖）、admin.html（頂部說明/側欄 Tab/空狀態）、app.js（API 回傳 message 與 LINE 推播文案）。**保留未動**：LINE 關鍵字觸發（找里長/有事找里長/許願池/表單）、`PAGE_VIEW_CODES`（platforms/intro/wish/schedule/bulletin/safety）與 DB CHECK、LIFF `?tab=` 參數、頭像與照片圖片。以下各節歷史條目沿用舊名，閱讀時以本對照表換算。
>
> **2026-12-02 品牌圖**：新增 `public/community-logo.jpg`（正砂社區圓形 logo：山/房子/波浪/文字），僅用於里民端 **啟動頁頭像**（liff.html L271）與 **頂部 header 頭像**（L574），維持圓形裁切與原尺寸；「候選人介紹」頁的大張人物照仍為 `/candidate.png`（L720，未換）。
>
> **2026-12-02 header 改版**：移除 header 內品牌文字（「正砂社區發展協會」與「幸福正砂」），LOGO 由 `h-6 w-6` 放大為 **`h-11 w-11`（44px）**；版面改為「LOGO 靠左、字體切換（標/大/特）＋LIFF 狀態＋盾牌靠右」（`justify-between`，右側 `gap-2`）；header 高度維持 `h-14`、啟動頁頭像不變。

### 頁面
- 核心政見（單欄主打卡 + 左圖右文卡，有封面圖、摘要、支持數；詳情視窗為**底部位板動畫**：遮罩淡入 300ms、卡片自螢幕下緣升起 420ms ease-out，關閉滑回 380ms ease-in，僅 `#platformModal` 生效、其他 modal 維持 `modal-in`）
- 候選人介紹（英雄區照片放大前置 + 真情信獨立主打卡 + 初心過渡 + 三張能力卡條列）
- 有事找里長（原「里民許願池」；表單層次優化：身分卡縮為一列、切換加強、內容框為主體、送出鈕紫色）
- 我的案件列表（原「我的許願」；依狀態分組、卡片層次、時間精簡、身分列隱藏）
- 我的案件列表上方**進度篩選**（全部 / 處理中 / 已完成，與「我要反映／我的案件」同套 segmented control 視覺）：
  - 純前端過濾 `state.wish.list`，不打新 API；處理中 = `已收到`/`處理中`/`已回覆`，已完成 = `已結案`（含未來可能的 `已取消`）
  - 按鈕顯示筆數 `(N)`：列表**載入完成後**（`finally`、`loading=false` 之後）才重算；從未載入不顯示、載入中顯示 `—`（避免 `(0)` 誤導）
  - 空狀態依篩選顯示（「目前沒有處理中的反映」等）
- 我的案件（列表 + 詳情）
- 競選行程（里民端：主打 hero 卡 + 即將到來/過往足跡分組 + 詳情 modal + 16:9 封面與相簿 + 影片外連 + 報名/取消報名；管理端可看到報名人數與報名名單）
- 報平安（?tab=safety 直開，不進底部導覽：每日簽到 + 個人資料/緊急聯絡人管理；管理端有待關懷名單與關懷紀錄）

### 許願相關（重點）
- 里民可填寫並送出許願
- 支援上傳最多 **3 張照片**；照片入口為**兩顆按鈕**：「拍照」（`capture="environment"`，單張，解決 LINE WebView 單一 file input 不出相機的問題）與「從相簿選擇」（可多選）；滿 3 張兩顆都停用，兩者走同一壓縮/預覽/刪除流程
- 前端壓縮為 webp 後，透過 signed URL 直傳 Supabase Storage
- 送出後寫入狀態「已收到」
- 「我的許願」可查看自己的歷史許願、照片、**完整處理時間軸**（對齊後端 `status_timeline` / `changed_at`）
- 所有相關 API 都需驗證 LINE ID Token
- 許願表單上方使用者卡片：移除「使用者識別」標題，隱私說明改為「？」彈窗（不佔大塊版面）

### 許願池後台管理（管理員專用）
- 管理員 LINE 白名單驗證（環境變數 `ADMIN_LINE_USER_IDS`）
- 前端 LIFF 登入後呼叫 `/api/admin/me` 判斷是否為管理員
- 管理入口：header 右上角盾牌圖示（僅管理員可見），點擊進入管理首頁
- 底部導覽永遠維持 4 個 Tab（核心政見/候選人介紹/里民許願池/競選行程），不再有第 5 個管理 Tab
- 管理首頁：模組列表（許願管理、政見管理可用、行程管理可用）
- 許願管理為子頁：管理首頁 → 許願列表 → 詳情處理，各層級有返回按鈕
- 許願列表頁：狀態 chips（全部/已收到/處理中/已回覆/已結案，含計數）、搜尋（姓名/電話/內容）、分頁
- 許願詳情頁：案件摘要、里民資訊（含複製電話/撥打）、完整內容、照片、目前回覆、操作區（狀態變更 + 回覆填寫 + 儲存）、處理歷程時間軸
- 變更狀態或回覆後，自動新增一筆 `user_feedback_status_logs`，`changed_by` 填入管理員 LINE user id
- 儲存成功後自動同步詳情與列表計數
- 管理 API 與里民 API 路徑與權限完全分隔

### 政見管理（管理員專用）
- 里民端政見改版：單欄主打卡（`is_featured` 筆，16:9 封面圖 + 摘要 + 支持數）+ 其餘左圖右文卡
- 每張卡（主打與小卡）都有「查看政見 →」提示：主打卡在右下（`text-xs`）、小卡在右欄底部與支持數同行靠右（`text-[11px]` 紫色，hover 箭頭微開）；**點擊區域仍是整張卡**（`data-platform-open`），非獨立按鈕
- 沒封面圖時用 `theme_color` + `icon` 做 fallback 色塊
- 詳情 modal 頂部可顯示封面圖，全文改用 `content` 欄位（fallback `description`）
- 政見管理列表：封面縮圖、標題、分類、支持數、排序、主打標記；可上移/下移、設為主打、進入編輯
- 政見編輯頁：封面上傳（前端壓縮 WebP → signed URL 直傳）/更換/刪除、分類（subtitle）、標題、列表摘要、完整內容、是否主打、是否上架
- 設為主打時自動取消其他筆主打（partial unique index 保證唯一性）
- 排序交換：PATCH sort_order 時後端自動與佔用者交換
- `is_published = false` 的政見里民端不顯示

### 管理端電腦版（許願管理 + 報平安管理 + 行程管理〔唯讀〕）
- **網址**：`https://zhengsha.vercel.app/admin.html`
- **登入方式**：電腦瀏覽器開啟後，透過**第二個 LIFF app**（`ADMIN_LIFF_ID`，與里民 LIFF 同一個 LINE Login 頻道）做 LINE Login（掃 QR 或用已登入的 LINE 帳號）
- **權限**：登入後打 `GET /api/admin/me` 檢查白名單（`ADMIN_LINE_USER_IDS`，後端以 LINE verify API 回傳的 `sub` 為準）；非白名單顯示「沒有管理權限」頁，**不會打任何會碰里民個資的 API**
- **登入／驗證中畫面標題**：「管理後台」（`<title>`、authScreen `<h1>`、header 三處一致）
- **頂部模組導覽**：header 內「許願池 | 報平安 | 競選行程」segmented tabs（預留未來政見）；`switchModule()` 互斥切換 `#moduleFeedback` / `#moduleSafety` / `#moduleEvents`，報平安與行程**第一次切換才打 API**（惰性載入）
- **功能（許願池）**：許願列表（桌面表格：狀態 chips 含計數、搜尋、分頁）＋ 詳情（左右雙欄：案件內容/照片/時間軸 + 里民資訊/狀態變更/回覆填寫）＋ 儲存（自動寫 `status_logs`）＋ 刪除（二次確認，接 `DELETE /api/admin/feedback/:id`）
- **許願狀態 chips 計數**：一律用 API 回傳的**全域 `counts`**（各狀態總數，後端 5 個獨立 head-count，不吃 `status`/`q`/`limit`/`offset` 參數），**不隨目前篩選/搜尋/分頁變動**（例：點「已結案」後「全部」數字不變）；分頁 UI 的總筆數另用 `data.pagination.total_count`（目前篩選+搜尋下的總數，只給分頁用，**不是**全域數字）
- **功能（報平安）**：沿用 `/api/admin/safety*` 同一組 API，後端零修改；列表（四組篩選 chips 含計數 + 表格：稱呼/狀態/未簽天數/里民電話/聯絡人/最後簽到/暫停至，暫停中顯示 amber chip 且不計入待關懷）＋ 詳情（雙欄：關懷歷史時間軸 + 近期簽到；里民/聯絡人電話一鍵複製、標記已電訪/已家訪 + 備註、「暫不提醒幹部 3 天」按鈕—暫停中隱藏顯示到期日）；已退出會員只可看不可操作
- **功能（競選行程，2026-09-25 起，本期唯讀）**：沿用 `/api/admin/events*` 同一組 API，後端零修改；列表（`GET /api/admin/events`，表格：標題〔truncate＋title 全名〕/時間〔`formatEventDateTimeDisplay` 固定台北 +8 24 小時制〕/地點/上架/報名人數，整列點擊進詳情、空狀態「尚無行程」、更新按鈕重抓）＋ 詳情（`GET /api/admin/events/:id`，雙欄：左＝標題/時間區間/地點/摘要/完整內容/封面與相簿〔可點開原圖〕/影片連結；右＝上架狀態、報名人數、**報名名單**〔與手機版同一份 `data.rsvps`：稱呼或「未留姓名」、電話一鍵複製、報名時間台北 24 小時、新到舊〕）；**本期不做**新增／刪除／編輯文案／上傳封面相簿／取消別人報名／LINE 通知按鈕（頁面有文字提示至手機盾牌管理操作）
- **電腦閱讀體驗**：內容最大寬度 1280px 置中左右留白；正文/表格/姓名/摘要 16px、時間與分類 14px（表格不低於 14px 的次要欄、主要欄 16px）；列高加大（py-4 + px-6）好點擊；chips/搜尋框/按鈕/狀態徽章同步放大；詳情標題 24px、正文 16px leading-8
- **API**：全部沿用既有 `/api/admin/*`，後端驗證邏輯零修改（同一 channel → 同 `aud`）；僅 `/api/client-config` 多回 `adminLiffId`
- **手機分流（2026-09-25 起）**：`bootstrap()` 在 LIFF init 前同步判斷——**寬度 < 768 或手機 UA**（如管理通知信連結在手機開啟）→ 顯示轉址提示 → 抓 `/api/client-config` 的里民 `liffId` → `location.replace('https://liff.line.me/<liffId>?tab=admin')`（管理員 → 盾牌管理首頁；非管理員 → liff.html 既有邏輯導回 platforms）；抓不到 `liffId` 顯示「請改用電腦前往管理後台」；**寬度 ≥ 768 且非手機 UA** → 電腦版流程完全不變（判斷在任何畫面渲染前執行，不閃版）；**通知信連結＝手機開 LIFF 管理、電腦開 admin.html，同一個網址自動分流**；本期未做 admin.html 整套 RWD
- **深連結（2026-09-25 起）**：`admin.html?module=<feedback|safety|events>&id=<該筆id>`——`bootstrap()` 登入成功後 `readAdminDeepLinkParams()`（search＋hash 皆可）切對應模組，有 id 再開該筆詳情（`openDetail`／`openSafetyDetail`／`openEventDetail`）；id 不存在／載入失敗由既有 handler toast＋回該模組列表（不白屏）；沒帶 id 只切模組；沒帶 module 走預設 feedback；手機分流 `redirectToMobileAdmin()` 會把 module/id 原樣接到 `liff.line.me/<liffId>?tab=admin&…`
- **登出**：`liff.logout()` 後重整；ID Token 過期（401）自動重新 `liff.login()`
- **手機 LINE 內的盾牌管理入口完全不受影響**（`public/liff.html` 未動）
- **環境變數**：`ADMIN_LIFF_ID`（Vercel 與本機 `.env` 都要設）；`.env.example` 已有說明

### 競選行程（里民端 + 管理端）
- 里民端行程頁：底部第 4 個 Tab「競選行程」
  - `GET /api/events` 回傳 `{ next, upcoming, past }`：主打 `next` 為 upcoming 第一筆（start_at >= now），列表中**不重複**；`upcoming` 為其餘即將到來、`past` 為過往足跡（upcoming/past **只看 `start_at`**）；支援 `?scope=upcoming`（只回 next+upcoming，DB 層 `start_at >= now`）與 `?scope=past`（只回 past，`start_at < now` desc）供裡民端兩段式載入，不帶 scope 回全部（相容舊契約）；列表封面 `cover_url` 一律簽**縮圖**（image transform width 1080 quality 70，transform 不可用自動退回原圖），詳情 `GET /api/events/:id` 才簽原圖（上傳時已壓 maxEdge 1600 WebP）
  - 主打 hero 卡（16:9 封面 + 標題 + 描述摘要 + 時間 + 地點 + 報名人數）
  - 即將到來/過往足跡分組，過往足跡視覺層次較低
  - 詳情 modal：封面（16:9 contain 預覽）、標題、時間區間、地點、`description`（列表摘要）、`content`（完整內容）、相簿縮圖、影片連結、報名人數 + 報名/取消按鈕
  - **報名規則**：已結束（`start_at < now`）不可「新」報名；但**已結束不擋取消報名**
  - 報名後同步更新詳情與列表的 `rsvp_count`
- 行程管理（管理員專用）：管理首頁「行程管理」模組卡片（可用）
  - 行程列表：標題、時間、上架狀態、報名人數；可新增、進入編輯、刪除
  - 行程編輯頁：標題、`description`（列表摘要）、`content`（完整內容）、`start_at`/`end_at`（**結束時間必須晚於開始時間，前端+後端都會檢查**）、`location`、`video_url`、封面上傳/更換/刪除、相簿上傳/刪除、`is_published` 上架、刪除此行程
  - **報名名單（2026-09-25 起）**：編輯頁「報名人數」卡內顯示報名名單（`GET /api/admin/events/:id` 回 `rsvps[]`：`line_user_id`/`display_name`/`phone`/`created_at` 新到舊；姓名與電話**逐欄**優先報平安〔`left_at IS NULL`〕→ 該 user 最近一筆反映 → null；查詢失敗 `rsvps=[]` 不 500）；空＝「尚無人報名」、有＝稱呼（無則「未留姓名」）＋電話一鍵複製＋報名時間（台北 24 小時）；**此頁不做取消別人報名**；admin.html 桌面版尚無行程模組、此次不動
  - 通知功能（後端文案寫死，**兩顆手動按鈕，上架不會自動群發**）：
    - `POST /api/admin/events/:id/notify-rsvp`（發 LINE 訊息給已報名里民）
    - `POST /api/admin/events/:id/notify-wish-pool`（發 LINE 訊息給曾使用許願池的里民）
    - 兩則通知都會消耗 LINE 官方帳號推播則數，建議謹慎使用
  - 行程時間顯示：畫面上一律 `YYYY/MM/DD HH:mm`（24 小時制，小時補零）；編輯頁的 `datetime-local` 系統挑選器可能仍是 12 小時，**下方另附 24 小時制可見文字**避免混淆
  - **行程時區單一來源（2026-09-22 起）**：所有行程時間一律以 **Asia/Taipei** 解讀與顯示。管理端 `datetime-local` 的無時區字串（如 `2026-11-01T11:00`）後端 `parseEventDateTime()` 視為台北時間（補 `+08:00`）再存 timestamptz（存 `03:00Z`）；顯示端 `formatEventDateTime`（app.js 通知用）／`formatEventDateTimeDisplay`／`formatEventDateTimeLocal`（liff.html 回填）固定 +8 用 UTC getter 格式化，不隨伺服器／裝置時區變動；upcoming/past、已結束不可報名皆絕對時間比較，存對即正確。**修復前經編輯頁儲存的舊資料被存成 +8 偏移（輸入 11:00 存成 11:00Z＝顯示 19:00），需逐筆重存修正，不可整批 UPDATE**
  - 上傳封面 / 相簿照片成功後，**只更新該區塊 DOM，不會重置表單其他已填欄位**（title、description、content、時間、地點、影片、上架等都保留）
- **圖文選單入口**：
  - 網址格式：`https://liff.line.me/{LIFF_ID}?tab=platforms|intro|wish|schedule|safety`（可用 search 或 hash 兩種）
  - 初始 Tab 規則：HTML 預設 4 個底部 Tab 的 panel 全部 `hidden`；**若 URL 讀不到 tab，不先顯示核心政見**
  - LIFF 啟動流程：頁面解析到 `</nav>` 時先用 inline script 把 search/hash 的 tab 提前打開（命中才顯示）；`liff.init()` 完成後再用 `location.search` → `location.hash` → `liff.permanentLink.createUrl()` 的順序重新解析一次，最後才 fallback platforms；目的是避免從 LINE 圖文選單進非政見頁時，**先閃核心政見再跳走**
  - 進哪個 Tab 才載該 Tab 的 API 資料（platforms/intro/wish/schedule），intro 以靜態為主，其餘 Tab 第一次進去時載入並快取，切回來不重抓
  - **啟動頁（splash）**：`<body>` 開頭即渲染純 CSS 啟動頁（頭像 + 名稱 + 載入轉圈，不依賴 Tailwind/Lucide/主 script），第一次開啟不再乾等空白；`bootstrap()` 中身分 + 初始 Tab + 管理員檢查都完成後才淡出移除（280ms），拿掉後直接是 `?tab=` 目標頁，**不會閃核心政見**；另有 **8 秒保險絲**（inline script `setTimeout`），主流程卡死也強制進頁，且超時時若所有面板仍 hidden 會緊急顯示 platforms 避免整頁空白
  - 政見封面、行程封面、相簿、管理列表縮圖全部 `loading="lazy"`，非當前 Tab 不急著載

### 報平安（里民端 + 管理端；?tab=safety 獨立頁，不進底部導覽）
- **定位**：里民每日簽到「我今天平安」；幹部從管理端看誰連續多天沒簽到（待關懷，見核心規則門檻），主動電訪/家訪並留下關懷紀錄
- **入口**：`?tab=safety` deep-link（圖文選單/官方帳號導流用）；**底部導覽維持 4 個 Tab**，safety 是隱藏第 5 個 panel，只有 URL 帶 tab 才會開
- **里民端（public/liff.html `safetyPanel`）**（第四期起為「申請 → 幹部核准」制，四態）：
  - 未加入／未通過：說明卡 + 申請表單（稱呼、本人電話、出生年〔**選填**，西元 1900–今年〕、緊急聯絡人姓名/電話）；**電話驗證與許願池同一套**：選填空白直接通過、非空只檢查長度 ≤ 30 不驗格式，過長時錯誤訊息區分「您的電話」/「聯絡人電話」；**稱呼預填 LINE 顯示名稱**（與許願表單 `#user_name` 同一來源，僅欄位為空時帶入、里民可改），稱呼欄下方有小字提示「建議填寫正確姓名或熟悉的外號，方便里辦聯繫」；**「您的電話」預填** `localStorage['zhengsha_resident_phone']`（與許願池送出後儲存同一 key，僅欄位為空時帶入）；未通過（rejected）者表單預填原資料、上方顯示幹部留的不通過原因（`reject_reason`），可修改後重新申請
  - 審核中（pending）：顯示「申請已送出、等候里辦審核」狀態卡，**不可簽到、不可改資料、不可撤回**
  - 已加入（approved）：大顆「我今天平安」簽到鈕（**冪等**：同日再按回 200 不報錯、不重複計次）、今日簽到時間、上次簽到日；**今日已簽時另顯示「連續 N 天」**（text-2xl emerald，給長者看的大字；後端現算 `streak`，今日未簽 = 0 不顯示）；「設定」可摺疊編輯稱呼/電話/聯絡人；「退出報平安」= soft delete（`left_at` 設時間），簽到歷史保留
  - 送出申請即本人同意，`line_user_id` 取自 LINE verify `sub`（不信前端）；核准或重新加入會**重設 `baseline_date`**（舊簽到不影響未簽天數計算；pending 申請時不重設，**核准當天才重設**）
- **管理端（管理首頁第 4 張模組卡「報平安」）**：
  - 名單（`GET /api/admin/safety`）：只列活躍會員（`left_at IS NULL`），同時顯示**本人電話與緊急聯絡人電話**（可點擊撥打）
  - 篩選 chips 五組含計數：全部 / **待審核** / 今日已簽 / 今日未簽 / **待關懷**（第四期起「全部」= approved + pending；**rejected 不進名單**）
  - 排序：待關懷優先（未簽天數多者在前）→ 其餘未簽 → 已簽；`missing_days` 與 `needs_care` 由後端計算
  - 名單上可一鍵標記「已電訪/已家訪」（備註可留空）；詳情頁（`GET /api/admin/safety/:id`）看完整關懷歷史 + 近期簽到紀錄，也可補備註標記關懷（`POST /api/admin/safety/:id/care`）；詳情頁另有「**暫不提醒幹部 3 天**」按鈕（見第三期），暫停中改顯示「幹部通知暫停至 YYYY/MM/DD」狀態、名單列顯示 amber chip
  - 後台徽章仍是主要看板（管理員自己上後台看）；第二期新增**排程通知**（見下方，只發本人提醒與幹部彙總，不對外群發）
- **核心規則（後端唯一可信）**：
  - 「今天」一律用 `Asia/Taipei` 時區由後端計算（`getTaipeiToday()`），不信前端傳的日期
  - 一天一筆簽到：`safety_checkins` 有 `UNIQUE(member_id, checkin_date)`
  - `missing_days` = 今天 − max(最後簽到日, baseline_date)；今日已簽 = 0
  - `streak` 連續簽到天數（`calculateSafetyStreak`，**只做顯示、不影響任何既有邏輯**）：從今天往回數 `safety_checkins.checkin_date`，日期須一天天相連、缺一天就停；今天未簽 = 0、已簽至少 1；**不跨過 `baseline_date`**（更早的舊簽到不接）；只數本會員的列；不存欄位不加表，status/checkin 回傳時現算
  - 待關懷 = 活躍 且 今日未簽 且 `missing_days >= SAFETY_CARE_MISSING_DAYS(3)`（且**未處於幹部通知暫停中**，見第三期）；**門檻常數單一來源**（`app.js` 頂部），chips 待關懷／`filter=care`／排序置頂／cron admin 全讀 `buildSafetyAdminItem` 的 `needs_care`，改一處全部同步。例：**週一簽過 → 週二(1)、週三(2) 仍不算 → 週四(3) 早上 09:00 才通知幹部、才進待關懷**（即兩個完整日沒簽，隔天早才提醒）；晚間催本人不受門檻影響（今日未簽 20:00 照催）
  - 關懷方式為「已電訪 / 已家訪 / 暫停幹部通知」三種（DB CHECK 約束；第三種由暫停按鈕自動寫入，不開放手動選）
- **第二期排程通知（Vercel Cron；已上線）**：
  - 端點：`GET /api/cron/safety-reminders/:type`（**路徑式 = Vercel Cron 用**，因 **Cron 不保留 query string**，Logs 只見路徑）＋ `GET|POST /api/cron/safety-reminders`（`?type=` 或 body `{ type }`，本機手動測試用，保留）；驗證 `Authorization: Bearer <CRON_SECRET>`：**未設 CRON_SECRET 回 503、錯誤回 401**
  - 每天**台北 20:00**（`0 12 * * *` UTC）`/resident`：對活躍且今日未簽的里民（**含今天剛加入尚未簽到者**）發本人提醒，文案固定「今天還沒報平安，點這裡補按即可。」+ `?tab=safety` LIFF 連結；已簽到者不發
  - 每天**台北 09:00**（`0 1 * * *` UTC）`/admin`：有待關懷（`missing_days >= 3`〔`SAFETY_CARE_MISSING_DAYS`〕，**沿用既有 `buildSafetyAdminItem` 計算，不重寫**）時通知 `ADMIN_LINE_USER_IDS` 每位管理員「報平安：目前有 N 位待關懷（前 3 筆稱呼，更多加「等」），請至後台查看。」+ `?tab=admin` 連結；**當天沒有待關懷就不發**（文案不變，門檻提高後人變少、通知變晚：週一簽 → 週四早才發）
  - 冪等：`safety_notification_logs` 的 `UNIQUE(notify_type, line_user_id, notify_date)` 保證每人每天每類型最多 1 則，cron 重跑不重發；**成功才寫 log**（push 失敗不佔當天額度、當天不重試）；單人 push 失敗不阻塞其他人，回傳 `attempted/succeeded/failed/skipped`
  - **家人（contact_phone）永遠不通知**；文案溫和，禁用「出事／意外」等字眼
  - 已於 2026-09-10 線上端到端驗證：401 擋未授權、新路徑 `/resident` 與 `/admin` 正確解析 type、真實推播成功（里民 1/1、管理員 2/2）、重跑冪等略過不重發
  - Hobby 方案 cron 上限 2 jobs/天各一次，本設計已貼滿（未來要加排程需升 Pro 或合併）
- **第三期「暫不提醒幹部」（已上線）**：
  - 背景：已電訪/家訪確認平安後，里民未簽到仍是待關懷 → 幹部每天被同一筆打擾；暫停讓幹部靜音 3 天、里民留在系統
  - 端點：`POST /api/admin/safety/:id/snooze`（requireAdmin；**天數後端寫死 3 天**（`SAFETY_SNOOZE_DAYS`），不收前端參數；已退出會員回 400）
  - 語義：`snooze_until = 按下當天（Asia/Taipei）+ 3`；**暫停中 = `snooze_until >= 今天`**（到期日當天仍暫停，隔天早上 09:00 推播自動恢復，不需等簽到、不需清除動作）；到期後按鈕才會再出現，**要再停必須再按一次**；無「取消暫停」功能（誤按頂多等 3 天）
  - **只關閉兩件事**：`needs_care`（→ 待關懷篩選/chip 計數不含此人 + 早上幹部推播 `admin_care` 不含、不計入 N）與排序置頂；**本人晚間催簽（`resident_same_day`）照常發**、`missing_days` 照算、名單仍顯示（顯示 amber「通知暫停至 YYYY/MM/DD」chip）、詳情/關懷歷史照常
  - 實作：`buildSafetyAdminItem` 加 `snoozeActive` 條件與 `admin_notify_snoozed` / `admin_notify_snooze_until` 回傳欄位（cron 與名單共用同一計算，**不重寫**）；3 個 select 欄位清單（名單/詳情/cron admin）補 `admin_notify_snooze_until`；電訪/家訪**不自動**暫停（兩個獨立操作）
  - 關懷歷史自動寫一筆：`method='暫停幹部通知'`、`note='至 YYYY/MM/DD（3 天）'`、`created_by`=按下管理員（前端徽章 amber + bell-off 圖示）；先 UPDATE 到期日再 INSERT 紀錄，紀錄寫入失敗會回 500 提示重按補寫（不留假紀錄）
  - 前端（僅 liff.html）：詳情「標記關懷」卡內 — 暫停中顯示 amber 狀態文字（隱藏按鈕）、未暫停顯示「暫不提醒幹部 3 天」按鈕 + 說明小字；名單列顯示暫停 chip；成功後 toast + 重抓名單與詳情
  - 新增欄位（migration `006_safety_snooze.sql`，已於 Supabase 執行）：`safety_members.admin_notify_snooze_until date`（NULL=從未暫停；舊值到期後留著無害）+ `safety_care_logs` method CHECK 放寬為三值（DO block 重建約束）
- **第四期「申請＋核准」制（本次變更）**：
  - 背景：新加入者須幹部審核才生效，避免匿名亂填直接進名單；既有簽到／催簽／暫停邏輯**零改動**，只在上面加狀態閘門
  - 狀態機：`approval_status` ∈ `pending`（新申請預設）→ `approved`（核准，行為與第四期前完全相同）／`rejected`（不通過，可修改後重新申請）；**核准前：不能簽到、不進晚間催本人（`resident_same_day`）、不進早上幹部通知（`admin_care`）、不算待關懷／今日未簽**；兩個 cron 與名單/care/snooze 端點一律加 `approval_status = 'approved'` 條件
  - 端點（皆 requireAdmin）：`POST /api/admin/safety/:id/approve`（適用 pending 與 rejected〔幹部反悔可直接核准〕；核准動作 = 寫 `reviewed_at`/`reviewed_by`、清 `reject_reason`、**`baseline_date` 重設為核准當天**〔避免一核准就待關懷〕、清殘留暫停 `admin_notify_snooze_until`；已 approved 回 200 冪等）與 `POST /api/admin/safety/:id/reject`（**僅 pending 可不通過**，approved 要移除請走里民自行退出；body `{ reason }` 選填 ≤ 200 字、rejected 可再改 reason 維持 rejected）
  - 里民端 `/api/safety/join` 改為送出申請：approved 未退出 → 409 已加入；pending → 409 審核中；rejected／已退出／無列 → 同一列寫成 pending（更新表單資料、`applied_at` 重置、清 `reviewed_*`/`reject_reason`；已退出者清 `left_at` 與殘留暫停）；**pending 期間不可改資料（`PATCH /api/safety/profile` 與 `DELETE /api/safety/membership` 均回 403/400 擋下）、不可撤回**；出生年 `birth_year int` 選填（1900 ≤ 值 ≤ 今年）
  - 管理端（liff.html 盾牌 + admin.html 電腦版同步）：chips 加「待審核」；pending 列顯示 sky「待審核」badge、未簽天數與最後簽到顯示「—」、稱呼後綴「（YYYY 年生）」、最後簽到欄改顯示申請時間；詳情頁 pending 顯示「審核申請」卡（核准／不通過＋原因 textarea），pending 時「標記關懷」與「暫不提醒幹部」皆唯讀隱藏；核准/不通過後重抓詳情與列表同步計數
  - 新增欄位（migration `007_safety_approval.sql`，已於 Supabase 執行）：`safety_members` 加 `approval_status text NOT NULL DEFAULT 'pending'`（CHECK 三值；**既有列 migration 內一律 backfill 為 `approved`**，行為不變）、`applied_at timestamptz NOT NULL DEFAULT now()`、`reviewed_at timestamptz`、`reviewed_by text`、`birth_year int`、`reject_reason text`

### 公布欄（里民端 + 管理端；?tab=bulletin 獨立頁，選前不進底部導覽）
- **定位**：給里民看的公告欄（競選期間展示用）；**底部導覽維持 4 個 Tab 不變**，bulletin 是隱藏 panel，只有 URL 帶 `?tab=bulletin` 才會開（同 safety 模式）；**圖文選單暫不加**、選後才考慮進底部
- **展示網址**：`https://liff.line.me/{LIFF_ID}?tab=bulletin`
- **資料表 `bulletin_posts`**：`title`（必填 ≤100）、`category`（五選一：**緊急／垃圾回收／里務／補助申請／其他**，DB CHECK）、`summary`（摘要 ≤300 選填，列表顯示）、`content`（內文必填 ≤5000）、`is_pinned`（置頂）、`is_published`（上架）、`expires_at`（到期時間 timestamptz，NULL = 永不過期）、`created_at`
- **里民端（public/liff.html `bulletinPanel`）**：列表上方 chips 可篩「全部＋五分類」（純前端過濾，同許願池模式）；**置頂在前**、其餘建立時間新到舊；**不上架或已過期不出現**（後端過濾）；點卡片開詳情 modal（分類徽章＋置頂＋標題＋發布日＋到期日＋摘要＋內文 `whitespace-pre-line`；列表 API 直接回全文，**不打第二支 API**）；空狀態「目前沒有公告」；**沒有報名、沒有留言**；「補助申請」類只顯示說明、**不做線上送件**；「其他」放不屬於前四類的公告
- **管理端（liff.html 盾牌第 5 張模組卡「公布欄」＋ admin.html 第 4 個分頁「公布欄」）**：列表（分類徽章＋上架/置頂/已過期徽章＋標題＋建立日＋到期日）；可**新增、修改、上架/下架（一鍵切換）、置頂（一鍵切換）、設分類、設到期日（datetime-local，台北時區同 `parseEventDateTime`）、刪除**（須 confirm）；表單 title/category/summary/content/expires_at/is_pinned/is_published
- **通知**：**未上架 → 上架轉換時**（含新增即上架）寫 `bulletin_new` 管理員通知＋寄即時 Email（沿用紅點/鈴鐺/深連結體系；下架再上架會再通知，語義上視為重新上架）
- **seed（migration 內）**：3 則可上架範例——【緊急】豪雨特報（置頂）、本週垃圾清運時間調整（垃圾回收）、里民活動中心借用須知（其他）
- **本期未做**：進底部四格（選後才做）、圖文選單入口、補助申請線上送件、公告附圖

### 管理員通知（第一期：後台紅點＋即時 Email）
- **寫入來源（只有四類，fire-and-forget）**：新反映（`POST /api/feedback` 成功後）、報平安待審核（`POST /api/safety/join` 成功後）、行程新報名（`POST /api/events/:id/rsvp` 成功後）、公布欄上架（`POST /api/admin/bulletin` 新增即上架、`PATCH /api/admin/bulletin/:id` 未上架→上架轉換時）→ 寫 `admin_notifications`；`insertAdminNotification()` 不 await、失敗只 log，**絕不擋里民主流程**；摘要不放完整電話（`buildFeedbackNotificationSummary` 只取稱呼 ≤20 字＋內容前 40 字）
- **後台紅點（liff.html 盾牌管理首頁＋admin.html header）**：
  - 鈴鐺按鈕＋紅點（未讀 >0 顯示，>99 顯「99+」）；點開為未讀列表（中文類型〔新反映／報平安待審核／行程新報名／公布欄新公告〕＋摘要＋相對時間），支援「全部已讀」
  - 點擊單則 → 標已讀＋導向：新反映→反映詳情、待審核→報平安該筆詳情、行程報名→liff.html 開該場編輯／admin.html 切行程模組開該場詳情（2026-09-25 起，原為提示改用手機盾牌端）、公布欄→開該則公告編輯；已讀標記失敗不擋導向
  - 輪詢：確認管理員身分後每 45 秒＋window focus／visibility 回前台，靜默拉 `unread-count` 更新紅點；**不新增底部 Tab（維持 4 個）**
- **即時 Email（Resend，2026-09-25 起取代每日彙整）**：四類通知**寫入成功後立刻**逐封寄給 `ADMIN_NOTIFY_EMAILS`（`sendAdminNotifyEmail()`，fire-and-forget，**無 key／寄信失敗只 log，不擋里民 201**）；主旨短（「【幸福正砂】新反映：摘要前 30 字」式）、摘要不含完整電話；**正文附深連結 `admin.html?module=<feedback|safety|events|bulletin>&id=<該筆id>`**（`buildAdminNotifyLink()` 依 `ref_table` 對照 module）——**電腦開啟 admin.html 自動切該模組並開該筆詳情（id 無效→toast＋回列表，不白屏）；手機開啟自動分流 LIFF 後由 `checkAdminIdentity()` 讀 module/id 直接開對應筆（liff.html 詳情函式皆獨立 by-id 抓資料；沒帶 module 開管理首頁，非管理員導回 platforms）**；**不寄**：每日簽到、取消報名、幹部操作（標記關懷／暫停／審核）
- **寄件人／回覆**：`ADMIN_NOTIFY_FROM`（已驗證自有網域 `notify@mail.zhengshavil.com`，顯示名「幸福正砂」；未設才 fallback `onboarding@resend.dev`）；`ADMIN_NOTIFY_REPLY_TO`（選填真實信箱，有設才帶 `reply_to`）
- **不做**（第一期）：每日簽到、取消報名、狀態變更、snooze 不寫通知；LINE 推播（避免消耗官方帳號額度）；API key 不進 repo／HANDOVER

### 瀏覽紀錄（2026-10-09：誰、何時、進了哪個分頁；只記里民端，不記管理端）
- **定位**：僅記錄里民端分頁瀏覽（誰／何時／哪頁），**不做地圖、熱點、停留時間**；只統計、無互動
- **資料表 `page_views`**：`line_user_id`（後端 verify 的 `sub`，不信前端）、`page_code`（DB CHECK 白名單）、`created_at`；**沒登入不寫入**（前端未登入／測試模式直接不送，後端 401 擋），不存「未登入」流水
- **寫入範圍（2026-10-09 起只記 6 個里民端分頁）**：`platforms`（核心政見）、`intro`（候選人介紹）、`wish`（有事找里長）、`schedule`（競選行程）、`bulletin`（公布欄）、`safety`（報平安）；**管理端一律不記**（liff.html 進盾牌管理、admin.html 進後台或切分頁都不打瀏覽紀錄；後端 `PAGE_VIEW_CODES` 已移除 `admin_*`，打了也 400）
- **寫入（fire-and-forget）**：liff.html `switchTab()` 切到上述分頁時打 `POST /api/page-views`（body 只帶 `page`；含初始載入）；**失敗只在後端 log / 前端 console.warn，不擋里民進頁；不發 LINE、不發 Email、不進紅點**
- **去重**：同一人、同一頁、5 分鐘內已有紀錄就略過（後端查 `idx_page_views_dedup`），**仍回成功**（冪等，前端無感）
- **舊管理頁紀錄**：DB 保留不刪；查詢一律 `.in('page_code', PAGE_VIEW_CODES)` 濾掉（今日統計與 session 皆然）
- **管理端查看（僅白名單管理員）**：liff.html 盾牌第 6 張模組卡＋admin.html 第 5 個分頁「瀏覽紀錄」——上方**今日（台北）各頁次數**（6 格里民端分頁，含 0，各頁原始次數、不合并），下方**最近 50 筆「一次瀏覽」**（同一人相鄰兩筆間隔 ≤ 30 分鐘合成一筆 session，超過 30 分鐘另開一筆；一列顯示：最後時間〔台北 24 小時 MM/DD HH:mm〕／姓名／看了幾頁／最後一頁）；**點列開詳情**：姓名下方顯示電話（解析序：報平安未退出〔`left_at IS NULL`〕的電話 → 最近一筆反映的電話 → 顯示「未留電話」；清單不顯示電話），依時間列出這一輪看過的頁面（手機 modal／電腦 modal，關閉回清單）；**姓名解析（三層）**：報平安稱呼 → 最近一筆反映姓名 → 好友名單 LINE 顯示名稱（`line_friends.display_name`，2026-10-10 加入）→ 「未留姓名」；API 不回傳 `line_user_id`（個資最小化）；空狀態「目前沒有瀏覽紀錄」

### 好友名單（2026-10-10：官方帳號好友＋曾使用頁面的里民；僅查看＋搜尋，里民端零改動）
- **定位**：管理端專用名冊——記錄「誰加過官方帳號好友／誰用過 App」；**里民端完全沒改**，無任何里民互動
- **資料表 `line_friends`**：`line_user_id`（UNIQUE，**同一個 LINE 編號只留一筆**）、`display_name`、`phone`、`joined_at`、`left_at`（取消好友**只填時間不刪列**）、`source`（CHECK：`加入好友`／`曾使用頁面`）
- **舊資料回補（migration 內一次性 SQL）**：來源四張表——`page_views`（瀏覽紀錄）／`user_feedback`（有事找里長）／`safety_members`（報平安）／`event_rsvps`（行程報名）出現過的每個 `line_user_id`；`joined_at` 取四表**最早出現時間**；姓名電話同瀏覽紀錄解析序（報平安未退出優先 → 最近一筆反映）；來源標 `曾使用頁面`（**不代表確定加過好友**）；`ON CONFLICT DO NOTHING` 重跑安全、不覆蓋既有 `加入好友` 記錄
- **即時寫入（既有 `/webhook`，line.middleware 驗簽）**：`handleEvent` 開頭分流——`follow` → upsert（來源 `加入好友`、`getProfile` 抓 displayName〔best-effort，失敗只 warn〕、重新加入清 `left_at`、payload 不帶 phone 故**保留舊值**）；`unfollow` → 只填 `left_at`（僅對 `left_at IS NULL` 的列）；失敗只 log，不讓 webhook 500
- **管理端查看（僅白名單管理員）**：liff.html 盾牌第 7 張模組卡＋admin.html 第 6 個分頁「好友名單」——清單顯示姓名／電話／加入時間〔台北 YYYY/MM/DD HH:mm〕／來源 badge（emerald 加入好友／slate 曾使用頁面）／是否已退出（已退出 rose badge＋整列半透明）；可搜尋姓名或電話（400ms debounce、後端 ilike 部分 match）；API 不回傳 `line_user_id`；空狀態「目前沒有好友」／搜尋無結果「找不到符合的好友」

---

## 4. 重要架構規則（必須遵守）

1. **身分驗證**
   - 前端使用 `liff.getIDToken()` 取得 token
   - 請求時放在 Header：`Authorization: Bearer <ID_TOKEN>`
   - 後端呼叫 LINE 官方 verify API 驗證
   - 以驗證後的 `sub` 作為唯一可信的 `line_user_id`
   - **絕對不信任**前端 body 傳來的 `line_user_id`

2. **照片上傳流程**
   - 前端先壓縮成 webp
   - 呼叫 `POST /api/feedback/upload-urls` 取得 signed upload URL
   - 前端用 PUT 直傳 Storage
   - 再呼叫 `POST /api/feedback` 建立許願並關聯照片

3. **權限**
   - 里民只能查看自己的許願
   - Service Role Key 只存在後端，不可暴露到前端
   - 管理員 API（`/api/admin/*`）必須通過 LINE ID Token 驗證 + `ADMIN_LINE_USER_IDS` 白名單雙重檢查
   - 非管理員呼叫管理 API 會收到 403，前端管理入口對非管理員完全不可見

4. **開發原則**
   - 在現有架構上迭代，不要重寫整個專案
   - 保持現有視覺風格一致（暖白背景 + 白色卡片 + 紫色主色 + 柔和陰影，避免深色與螢光粉）
   - 重要變更需更新本 HANDOVER.md
   - 管理 API 與里民 API 路徑與權限必須完全分隔，不可混用
   - 圖文選單 deep-link 優先序：`location.search` → `location.hash` → `liff.permanentLink.createUrl()`；URL 無 tab 時**決不可**在 `liff.init()` 前預設顯示核心政見
   - 頁面資料載入遵循「進哪個 Tab 才載哪個」：platforms/wish/schedule 皆為第一次切到該 Tab 才打 API，並做快取；intro 以靜態為主，不觸發額外 API
   - 所有政見/行程封面、相簿、列表縮圖皆使用 `loading="lazy"`，非當前畫面不急著載

---

## 5. 主要檔案

| 檔案 | 說明 |
|------|------|
| `public/liff.html` | 前端主檔（里民端 + 手機管理端，幾乎所有 UI 與前端邏輯） |
| `public/admin.html` | 管理端電腦版（許願管理 + 報平安管理 + 行程管理〔唯讀〕，LINE Login via 第二個 LIFF app） |
| `app.js` | 後端 API 與 LINE 身分驗證 |
| `schema.sql` / `supabase/migrations/` | 資料庫結構 |
| `.env` | 本機環境變數（不可提交 Git） |
| `.env.example` | 環境變數範本 |

---

## 6. 資料庫與 Storage

### 主要資料表
- `user_feedback`：許願主表
- `user_feedback_photos`：照片紀錄
- `user_feedback_status_logs`：狀態歷程
- `campaign_platforms`：核心政見
- `campaign_events`：競選行程主表（title/description/content/start_at/end_at/location/cover_image_path/video_url/rsvp_count/is_published）
- `campaign_event_photos`：行程相簿照片
- `event_rsvps`：行程報名紀錄（`UNIQUE(event_id, line_user_id)`）
- `safety_members`：報平安會員（`line_user_id` UNIQUE、`baseline_date` 起算日、`left_at` soft delete；重新加入重設 baseline_date；`admin_notify_snooze_until` 幹部通知暫停到期日，NULL=從未暫停；第四期審核欄位：`approval_status`〔CHECK：`pending`/`approved`/`rejected`，DEFAULT `pending`〕、`applied_at` 申請時間、`reviewed_at`/`reviewed_by` 審核時間與審核人、`birth_year` 出生年〔選填〕、`reject_reason` 不通過原因〔≤ 200 字，里民看得到〕）
- `safety_checkins`：每日簽到（`UNIQUE(member_id, checkin_date)`，一天一筆；CASCADE 刪除）
- `safety_care_logs`：關懷紀錄（`method` CHECK：`已電訪`/`已家訪`/`暫停幹部通知`、`note` 備註、`created_by` 管理員 LINE id；CASCADE 刪除）
- `safety_notification_logs`：報平安通知發送紀錄（`notify_type` CHECK：`resident_same_day`/`admin_care`、`UNIQUE(notify_type, line_user_id, notify_date)` 冪等；**成功才寫**；不 FK `safety_members`，管理員收件人不一定是會員）
- `admin_notifications`：管理員通知（`type` CHECK：`feedback_new`/`safety_pending`/`event_rsvp`/`bulletin_new`、`title`、`summary`〔不放完整電話〕、`ref_table`、`ref_id` text；三處里民 API 成功後 fire-and-forget 寫入，失敗不擋主流程）
- `admin_notification_reads`：管理員通知已讀紀錄（`UNIQUE(notification_id, line_user_id)` 每人每則一筆、upsert `ignoreDuplicates` 冪等；`notification_id` FK CASCADE）
- `bulletin_posts`：公布欄公告（`title` ≤100、`category` CHECK 五值：`緊急`/`垃圾回收`/`里務`/`補助申請`/`其他`、`summary` ≤300 選填、`content` ≤5000、`is_pinned` 置頂、`is_published` 上架、`expires_at` 到期日 NULL=永不過期〔過期里民端不顯示〕、`created_at`；里民端排序：置頂在前、建立時間新到舊）
- `page_views`：瀏覽紀錄（`line_user_id` 後端 verify 的 sub、`page_code` CHECK 11 個頁面代碼、`created_at`；未登入不寫入；同人同頁 5 分鐘去重）
- `line_friends`：官方帳號好友名單（`line_user_id` UNIQUE 一人一筆、`display_name`/`phone`、`joined_at` 加入時間、`left_at` 退出時間〔取消好友只填不刪〕、`source` CHECK：`加入好友`〔webhook follow〕/`曾使用頁面`〔舊資料回補〕、`picture_url` LINE 頭像網址〔2026-10-11 加入，僅 follow 時寫入，舊資料 NULL〕；listing 索引 `(left_at, joined_at DESC)`）

> 報平安 schema 詳見 `supabase/migrations/004_safety_schema.sql`、通知紀錄表詳見 `005_safety_notifications.sql`、暫停欄位詳見 `006_safety_snooze.sql`、申請審核欄位詳見 `007_safety_approval.sql`（皆已於 Supabase 執行）；管理員通知兩張表詳見 `008_admin_notifications.sql`（已於 Supabase 執行）；公布欄詳見 `009_bulletin_posts.sql`（已於 Supabase 執行）；瀏覽紀錄詳見 `010_page_views.sql`（已於 Supabase 執行）；好友名單詳見 `011_line_friends.sql`（含四表舊資料回補）、頭像欄位詳見 `012_line_friends_picture.sql`（**011/012 尚未於 Supabase 執行，需手動執行後功能才有資料**）

### 狀態值
`已收到` / `處理中` / `已回覆` / `已結案`

### Storage
- Bucket 名稱：`wish-photos`（private）— 路徑格式 `{line_user_id}/{feedback_id 或 temp}/{uuid}.webp`
- Bucket 名稱：`platform-covers`（private）— 政見封面
- Bucket 名稱：`event-covers`（private）— 行程封面，路徑格式 `{event_id}/{uuid}.webp`

### Row Level Security（2026-12-09）
- **migration `018_enable_rls.sql`（⚠️ 需手動於 Supabase SQL Editor 執行；冪等可重跑）**：public schema 全部 20 張表 `ENABLE ROW LEVEL SECURITY`，並對 `anon` / `authenticated` 建立 **RESTRICTIVE 全命令拒絕政策** `deny_all_anon_authenticated`（`USING (false) WITH CHECK (false)`）；另含 DO 迴圈保險（清單外/未來新增的 public 表一併啟用）＋結尾驗證查詢（列出 `rls_enabled` 與 `policy_count`）。
- 效果：anon 直連 PostgREST 讀不到任何資料、寫入被拒（消掉 Dashboard「Table publicly accessible」警告）；`service_role` 具 `BYPASSRLS`，後端不受影響。
- **配套程式調整（非邏輯變更）**：`app.js` 5 處原本使用 anon client 的呼叫已改用 `supabaseAdmin`——`GET /api/platforms`、`GET /api/platforms/:id`、`POST /api/platforms/:id/agree` 的 guard 與 `incrementPlatformAgreeCount`（讀＋寫）、`verifySupabaseConnection`。anon client 僅保留於 `runtimeConfig.hasSupabaseCredentials` 設定檢查。
- Storage 既有 RLS 政策未動（本 migration 只碰 `public` schema）。

---

## 7. 主要 API

### 里民端 API

所有以下 API 都需要 `Authorization: Bearer <LIFF_ID_TOKEN>`：

| 方法 | 路徑 | 說明 |
|------|------|------|
| POST | `/api/feedback/upload-urls` | 取得照片上傳用 signed URL |
| POST | `/api/feedback` | 建立許願（含照片關聯） |
| GET | `/api/my-feedback` | 我的許願列表 |
| GET | `/api/my-feedback/:id` | 我的許願詳情（含照片 signed URL、狀態時間軸） |
| GET | `/api/events` | 公開行程列表（`is_published = true`），回傳 `{ next, upcoming, past }` |
| GET | `/api/events/:id` | 單筆行程詳情（含封面 signed URL、相簿 signed URL、`my_rsvp`） |
| GET | `/api/bulletin` | 公布欄列表（公開，免驗證；僅 `is_published = true` 且未過期，置頂在前、建立時間新到舊，回 `{ items }` 含全文，前端直接開詳情） |
| POST | `/api/events/:id/rsvp` | 報名行程（已結束 `start_at < now` 擋新增） |
| DELETE | `/api/events/:id/rsvp` | 取消報名（**不擋已結束**） |
| GET | `/api/safety/status` | 我的報平安狀態（joined、`approval_status`〔null/pending/rejected/approved，前端據此切四態〕、rejected 時附 `reject_reason`、今日是否已簽、上次簽到日、approved 時另附 `streak` 連續簽到天數〔後端現算，今日未簽 = 0〕） |
| POST | `/api/safety/join` | 送出加入申請（第四期：新申請/重新申請寫成 `pending`；已 approved → 409 已加入、pending → 409 審核中；出生年選填 1900–今年） |
| PATCH | `/api/safety/profile` | 修改稱呼/本人電話/緊急聯絡人（**僅 approved**；pending 回 403） |
| POST | `/api/safety/checkin` | 今日簽到（**冪等**：同日再按回 200 不重複計次；**僅 approved**，pending/rejected 回 403；成功 payload 一律帶更新後的 `streak`） |
| DELETE | `/api/safety/membership` | 退出報平安（soft delete，簽到歷史保留；**僅 approved**，pending/rejected 回 403 無需退出） |

### 管理員端 API（許願池後台管理）

所有 `/api/admin/*` API 都需要 `Authorization: Bearer <LIFF_ID_TOKEN>`，且 `sub` 必須在 `ADMIN_LINE_USER_IDS` 白名單內，否則回傳 403：

| 方法 | 路徑 | 說明 |
|------|------|------|
| GET | `/api/admin/me` | 回傳 `{ is_admin }` 供前端判斷是否顯示管理入口 |
| GET | `/api/admin/notifications` | 管理員通知列表，支援 `unread=1`（只列未讀）與 `limit`（預設 30、上限 100），回 `{ items, unread_count }`（items 附 `is_read`） |
| GET | `/api/admin/notifications/unread-count` | 未讀數（紅點輪詢用，每 45 秒 + focus） |
| POST | `/api/admin/notifications/:id/read` | 標記單則已讀（upsert `ignoreDuplicates` 冪等；通知不存在 404；回新版 `unread_count`） |
| POST | `/api/admin/notifications/read-all` | 全部已讀（批次補上缺的 read 列；回 `{ unread_count: 0, marked }`） |
| GET | `/api/admin/feedback` | 全部許願列表，支援 `status` / `q` / `limit` / `offset`，並回傳各狀態計數 |
| GET | `/api/admin/feedback/:id` | 單筆許願詳情（含照片 signed read URL、`status_logs` 含 `changed_by`、`reply_summary`） |
| PATCH | `/api/admin/feedback/:id` | 變更狀態與/或回覆，body `{ status, reply_summary }`，自動寫入一筆狀態歷程（`changed_by` = 管理員 LINE user id） |
| DELETE | `/api/admin/feedback/:id` | 刪除單筆許願（requireAdmin；刪前確認存在；CASCADE 刪 photos/status_logs 並移除 Storage `wish-photos` 檔案） |
| GET | `/api/admin/platforms` | 全部政見列表（含未上架），含封面 signed read URL |
| GET | `/api/admin/platforms/:id` | 單筆政見完整資料 |
| PATCH | `/api/admin/platforms/:id` | 更新標題/分類/摘要/內文/排序/主打/上架；設新主打時自動取消其他主打 |
| POST | `/api/admin/platforms/:id/cover-upload-url` | 取得封面 signed upload URL |
| PATCH | `/api/admin/platforms/:id/cover` | 回寫封面 storage_path（上傳後呼叫，自動刪舊封面） |
| DELETE | `/api/admin/platforms/:id/cover` | 刪除封面圖 |
| GET | `/api/admin/events` | 全部行程列表（含未上架），含封面 signed URL |
| GET | `/api/admin/events/:id` | 單筆行程完整資料（含封面、相簿 signed URL、`rsvps[]` 報名名單：`line_user_id`/`display_name`/`phone`/`created_at` 新到舊，姓名電話逐欄優先報平安〔未退出〕→ 最近反映 → null，查詢失敗回 `[]` 不 500） |
| POST | `/api/admin/events` | 新增行程（最小 payload 建立未上架草稿） |
| PATCH | `/api/admin/events/:id` | 更新標題/description/content/start_at/end_at/location/video_url/is_published |
| DELETE | `/api/admin/events/:id` | 刪除行程（一併移除封面、相簿、報名紀錄） |
| POST | `/api/admin/events/:id/cover-upload-url` | 取得封面 signed upload URL |
| PATCH | `/api/admin/events/:id/cover` | 回寫封面 storage_path（自動刪舊封面） |
| DELETE | `/api/admin/events/:id/cover` | 刪除封面 |
| POST | `/api/admin/events/:id/album-upload-url` | 取得相簿照片 signed upload URL |
| POST | `/api/admin/events/:id/album` | 回寫相簿照片 storage_path |
| DELETE | `/api/admin/events/:id/album/:photoId` | 刪除單張相簿照片 |
| POST | `/api/admin/events/:id/notify-rsvp` | 發訊給已報名里民（文案後端寫死） |
| POST | `/api/admin/events/:id/notify-wish-pool` | 發訊給許願池里民（文案後端寫死） |
| GET | `/api/admin/safety` | 報平安名單（活躍會員），支援 `filter=all/pending/checked/unchecked/care`，回傳各組計數與 derived 欄位（checked_in_today / missing_days / needs_care / latest_care；pending 成員 missing_days 為 0、needs_care 恆 false） |
| GET | `/api/admin/safety/:id` | 單筆詳情（會員資料 + 審核欄位 + 近期簽到紀錄 + 完整關懷歷史） |
| POST | `/api/admin/safety/:id/care` | 標記關懷，body `{ method: '已電訪'\|'已家訪', note }`（**僅 approved**，否則 400） |
| POST | `/api/admin/safety/:id/approve` | 核准加入申請（第四期；pending/rejected → approved，重設 `baseline_date` 為核准當天、清 `reject_reason` 與殘留暫停；已 approved 冪等回 200） |
| POST | `/api/admin/safety/:id/reject` | 不通過申請（第四期；**僅 pending**，approved 回 400；body `{ reason }` 選填 ≤ 200 字） |
| GET | `/api/admin/bulletin` | 公布欄完整列表（含未上架、已過期），置頂在前、建立時間新到舊 |
| POST | `/api/admin/bulletin` | 新增公告（`title`/`category`/`content` 必填、`summary`/`expires_at` 選填、`is_pinned`/`is_published` 預設 false；新增即上架 → fire-and-forget 管理員通知 `bulletin_new`） |
| PATCH | `/api/admin/bulletin/:id` | 選擇性更新任一欄位（`expires_at` 空字串 = 清空到期日；未上架 → 上架轉換時通知 `bulletin_new`） |
| DELETE | `/api/admin/bulletin/:id` | 刪除公告 |
| POST | `/api/page-views` | 記錄一次分頁瀏覽（body 只帶 `page`，**僅 6 個里民端頁碼**；需 LINE ID Token，後端以 verify 的 `sub` 為準；同人同頁 5 分鐘內略過仍回成功） |
| GET | `/api/admin/page-views` | 瀏覽紀錄統計（requireAdmin）：今日（台北）各頁次數 `today_counts`＋最近 50 筆「一次瀏覽」`sessions`〔同人相鄰 ≤30 分鐘合併；每筆含 name/phone〔報平安未退出→最近一筆反映→null〕/started_at/ended_at/views_count/last_page_code/views 明細；查詢濾掉 `admin_*` 舊紀錄；不回傳 line_user_id〕 |
| GET | `/api/admin/friends` | 好友名單（requireAdmin），支援 `?q=` 搜尋姓名或電話（ilike 部分 match，去除 `(),%`）；回 `{ items, q }`（display_name/phone/joined_at/left_at/source，最多 500 筆 joined_at 新到舊；不回傳 line_user_id） |

### 排程任務 API（Cron）

`/api/cron/*` **不走 LINE ID Token**，改用 `Authorization: Bearer <CRON_SECRET>` 驗證（`CRON_SECRET` 未設定回 503、錯誤回 401）：

| 方法 | 路徑 | 說明 |
|------|------|------|
| GET | `/api/cron/safety-reminders/resident` | 台北每天 20:00 催本人（Vercel Cron 用；**Cron 不保留 query string，故 cron 路徑一律用路徑區分**） |
| GET | `/api/cron/safety-reminders/admin` | 台北每天 09:00 通知幹部待關懷（Vercel Cron 用） |
| GET | `/api/cron/safety-reminders?type=resident\|admin` | 同上功能，本機 curl 測試用（保留） |
| POST | `/api/cron/safety-reminders` | 同上，body `{ type }`，本機 curl 測試用（保留） |

---

## 8. 部署與環境變數

### GitHub
- 倉庫：`zhengsha2026-lgtm/zhengsha`
- 主分支：`main`

### Vercel
- 專案名稱：`zhengsha`
- 已設定 Git 整合，push 到 main 後應自動部署

### 必要環境變數（Vercel 與本機 .env 都要有）
- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`（僅後端）
- `LINE_LOGIN_CHANNEL_ID`
- `ADMIN_LINE_USER_IDS`（逗號分隔多個 LINE user id，即 LINE verify API 回傳的 `sub`；管理員從 LIFF 登入後可從 `user_feedback.line_user_id` 或後端 log 查得自己的 sub）
- `ADMIN_LIFF_ID`（管理端電腦版用的第二個 LIFF app ID，Endpoint URL = `https://zhengsha.vercel.app/admin.html`，與里民 LIFF 同一個 LINE Login 頻道；记得也把該網址加入頻道 Callback URL）
- `CRON_SECRET`（報平安排程通知的 Bearer token，亂數字串如 `openssl rand -hex 32`；Vercel Cron 呼叫 `/api/cron/*` 時自動帶 `Authorization: Bearer <CRON_SECRET>`；未設定 = 排程停用）
- `RESEND_API_KEY`（管理員即時 Email 用；**未設定 = 跳過寄信**，僅 log 不報錯，後台紅點不受影響；resend.com 免費方案即可）
- `ADMIN_NOTIFY_EMAILS`（收件人，逗號分隔多個 email；三類事件當下逐封寄出）
- `ADMIN_NOTIFY_FROM`（寄件人；已驗證自有網域 `notify@mail.zhengshavil.com`，未設定才 fallback `onboarding@resend.dev`）
- `ADMIN_NOTIFY_REPLY_TO`（選填 Reply-To 真實信箱如 Gmail；有設才帶，沒設不帶）
- 以及其他既有的 LINE / LIFF 相關變數

### Vercel Cron（已寫進 `vercel.json`，部署即生效）
- `0 12 * * *` UTC（= 台北 20:00）→ `GET /api/cron/safety-reminders/resident`：催本人
- `0 1 * * *` UTC（= 台北 09:00）→ `GET /api/cron/safety-reminders/admin`：通知幹部
- **教訓：Vercel Cron 不保留 query string**（Dashboard Logs 只會看到路徑），cron 端點一律用路徑參數，不靠 `?type=`
- Hobby 方案上限 2 個 cron jobs（每天各一次），目前已用滿；執行紀錄可在 Vercel Dashboard → Deployments → Cron Jobs 查看

> `.env` 只存在本機，禁止提交到 GitHub。

---

## 8.1 許願池後台管理運作說明

### 管理員白名單設定
1. 在 LINE Developers 開 LIFF 與 LINE Login 頻道（已存在）
2. 管理員先以一般 LIFF 流程登入應用並送出一筆測試許願
3. 至 Supabase Dashboard → `user_feedback` 表 → 複製自己的 `line_user_id`（即 LINE 的 `sub`）
4. 將此 id 加入 Vercel 與本機 `.env` 的 `ADMIN_LINE_USER_IDS`（多個以逗號分隔）
5. 重新部署後，該 LINE 帳號再次開啟 LIFF 時，header 右上角會自動出現盾牌管理圖示

### 前端管理入口的運作邏輯
- `bootstrap()` → `initializeIdentity()` 完成後，再呼叫 `checkAdminIdentity()`
- `checkAdminIdentity()` 內部呼叫 `GET /api/admin/me`：
  - 200 + `is_admin: true` → 顯示 header 右上角管理圖示
  - 403（非管理員或白名單未設定）→ 靜默隱藏管理圖示
  - 401（未登入）→ 靜默隱藏管理圖示
- 底部導覽永遠維持 4 個 Tab，不再動態切換 grid-cols
- 點 header 圖示 → `switchTab('admin')` → 顯示 adminPanel → `switchAdminView('home')`
- 管理首頁有四個模組卡：許願管理（可用）、政見管理（可用）、行程管理（可用）、報平安（可用）
- 許願管理流程：管理首頁 → 許願列表（返回管理首頁）→ 詳情處理（返回列表）
- 政見管理流程：管理首頁 → 政見列表（返回管理首頁，可上移/下移/設主打/進入編輯）→ 編輯頁（返回列表）
- 行程管理流程：管理首頁 → 行程列表（返回管理首頁，可新增/編輯/刪除）→ 編輯頁（返回列表，封面/相簿/時間/影片/文案/上架/通知；**封面/相簿上傳後只更新自己那塊 DOM，不會清空其他已填欄位**；編輯頁「報名人數」卡內含報名名單）
- 行程管理（電腦版 admin.html，2026-09-25 起）：頂部分頁「競選行程」→ 列表（整列點擊進詳情）→ 詳情（**唯讀**：內容/封面/相簿/影片 + 報名人數與報名名單；新增/編輯/刪除/通知仍須至手機盾牌管理）
- 報平安流程：管理首頁 → 簽到名單（返回管理首頁；篩選 chips 全部/今日已簽/今日未簽/待關懷、可一鍵標記已電訪/已家訪）→ 詳情頁（返回名單；完整關懷歷史 + 近期簽到 + 補備註標記關懷）
- 行程通知兩顆手動按鈕：`notify-rsvp`（已報名里民）、`notify-wish-pool`（許願池里民），不會自動發，會消耗 LINE 官方帳號推播則數
- 行程時間 24 小時制統一顯示；編輯頁 `datetime-local` 之下另附 `YYYY/MM/DD HH:mm` 文字；**結束時間必須晚於開始時間，前後端雙重檢查**
- 若 URL 帶有 `?tab=admin` 且確認為管理員，自動切換到管理面板
- 若 URL 帶有 `?tab=admin` 但非管理員，自動導回 `platforms`
- 非管理員無法透過任何方式（包含手動切換）進入管理面板：`switchTab('admin')` 會被導回 `platforms`

---

## 9. 目前已知狀態與下一步

### 已完成
- 許願送出（含照片）
- 我的許願列表與詳情
- LINE ID Token 身分驗證
- 基本部署流程
- 里民端許願 UI 優化：移除「使用者識別」標題、隱私說明改「？」彈窗、我的許願詳情改顯示完整處理時間軸（修正欄位對齊 `status_timeline` / `changed_at`）
- **許願池後台管理**（第一階段）
  - 管理員 LINE 白名單驗證
  - 管理入口：header 右上角盾牌圖示（僅管理員可見），底部永遠 4 個 Tab
  - 管理首頁：模組列表（許願管理可用、政見管理可用、行程管理可用）
  - 許願管理子頁：列表（含狀態 chips 計數、搜尋、分頁）+ 詳情（照片 signed URL、處理歷程時間軸、狀態變更/回覆填寫、自動寫入 `changed_by`）
  - **刪除案件**：詳情頁危險區「刪除此許願」，確認視窗顯示編號／申請人／內容摘要（前 40 字）；`DELETE /api/admin/feedback/:id`（requireAdmin）會刪 `user_feedback` 主表（`user_feedback_photos`、`user_feedback_status_logs` 依 CASCADE 一併刪）並清除 Storage `wish-photos` 對應檔案；成功後回管理列表並重抓；失敗 toast 顯示原因。里民端無刪除入口
- **核心政見改版**
  - 里民端：單欄主打卡（`is_featured`，16:9 封面 + 摘要 + 支持數）+ 其餘左圖右文卡；沒圖用 `theme_color` + `icon` fallback；詳情 modal 頂部加封面圖
  - 管理端：政見管理列表（封面縮圖、排序上移/下移、設為主打）+ 編輯頁（封面上傳/更換/刪除、文案、主打、上架）
  - 新增欄位：`summary`, `content`, `cover_image_path`, `is_featured`, `is_published`
  - 新增 Storage bucket：`platform-covers`（private，RLS 拒絕 anon/authenticated）
  - 政見管理 API：list / detail / patch / cover-upload-url / cover patch / cover delete
- **競選行程模組（已上線）**
  - 里民端：底部第 4 個 Tab「競選行程」；主打 hero 卡（`upcoming` 第一筆，列表不重複）+ 即將到來/過往足跡分組（兩者只看 `start_at`）+ 詳情 modal（16:9 封面 contain 預覽、`description` 為列表摘要、`content` 為完整內文）+ 相簿縮圖 + 影片外連 + 報名/取消（已結束 `start_at < now` 擋**新**報名、不擋取消報名）
  - 管理端：管理首頁「行程管理」已可用；行程列表（標題/時間/上架/報名人數）+ 編輯頁（標題、description/content、start_at/end_at 結束必須晚於開始前後端都查、location、video_url、封面、相簿、is_published 上架、刪除）
  - LINE 通知：兩顆管理員手動按鈕（`notify-rsvp` 提醒已報名者、`notify-wish-pool` 通知曾使用許願池的里民）；上架**不會自動群發**；文案後端寫死；會消耗 LINE 官方帳號推播則數
  - 行程時間：畫面顯示統一 `YYYY/MM/DD HH:mm`（24 小時制，小時補零）；編輯頁 `datetime-local` 系統挑選器可能仍是 12 小時，下方另附 24 小時制文字避免誤判
  - 上傳封面 / 相簿成功後只更新該區塊 DOM，不清空 title/description/content/時間/地點/影片/上架等已填欄位
  - 新增資料表：`campaign_events`、`campaign_event_photos`、`event_rsvps`（`UNIQUE(event_id, line_user_id)`）
  - 新增 Storage bucket：`event-covers`（private，RLS 拒絕 anon/authenticated）
  - 行程 API：里民 list/detail/rsvp join/rsvp cancel；管理 list/detail/create/patch/delete/cover/album/notify-rsvp/notify-wish-pool
- **LIFF 啟動與載入速度優化（防閃政見 + 分頁載入）**
  - 圖文選單網址：`https://liff.line.me/{LIFF_ID}?tab=platforms|intro|wish|schedule|safety`（search 或 hash 兩種都支援）
  - HTML 預設 4 個底部 Tab panel 全部 `hidden`；頁面解析到 `</nav>` 後立即執行一段 inline script，先以 search+hash 命中的 tab 開啟對應頁面，**若沒讀到 tab 就全部保持 hidden，不落回 platforms**
  - `liff.init()` 成功後再解析一次：來源優先序 `location.search` → `location.hash` → `liff.permanentLink.createUrl()`（圖文選單參數常藏在這），最後才 fallback platforms
  - 深度連結非政見 tab 時，第一眼不再出現核心政見列表或政見骨架
  - **啟動頁（splash）**：`<body>` 開頭純 CSS 啟動頁（`#appSplash`，頭像 + 名稱 + spinner + 「載入中…」，z-70 蓋全頁不透明），不依賴 Tailwind/Lucide/主 script，HTML 一落地即顯示；`bootstrap()` 中 `liff.init` + 初始 Tab 解析 + `checkAdminIdentity()` 完成後呼叫 `window.__zhengshaDismissSplash()` 淡出移除；inline script 掛 **8 秒保險絲** `setTimeout`，超時強制進頁（若面板全 hidden 緊急顯示 platforms）
  - 進哪個 Tab 才載該 Tab API：platforms/wish/schedule/safety 第一次進去時載入並快取，切回來不重抓；intro 以靜態為主
  - 政見封面、行程封面、相簿、管理列表縮圖：全部 `loading="lazy"`
- **報平安模組（已上線；?tab=safety 獨立頁）**
  - 里民端：未加入（說明 + 加入表單：稱呼/本人電話/緊急聯絡人；稱呼預填 LINE 顯示名稱、電話預填許願池 localStorage，皆可改）/ 已加入（大顆「我今天平安」簽到鈕、冪等、設定摺疊編輯、退出 soft delete）兩種畫面；底部導覽維持 4 Tab 不變，safety 僅 deep-link 進入
  - 管理端：管理首頁第 4 張模組卡「報平安」→ 名單（四組篩選 chips 含計數、待關懷優先排序、顯示本人與緊急聯絡人電話、一鍵標記關懷）→ 詳情（完整關懷歷史 + 近期簽到 + 補備註關懷）
  - 後端規則：台灣時區後端算今天、`UNIQUE(member_id, checkin_date)` 一天一筆、簽到冪等、missing_days = 今天 − max(最後簽到日, baseline_date)、待關懷 = 活躍且今日未簽且 missing_days ≥ 3（`SAFETY_CARE_MISSING_DAYS`，2026-09-12 起；原為 ≥ 2，週一簽→週四早才通知幹部）、重新加入重設 baseline_date、退出為 soft delete
  - 新增資料表（migration `004_safety_schema.sql`，已於 Supabase 執行）：`safety_members` / `safety_checkins` / `safety_care_logs`
  - API：里民 status/join/profile/checkin/membership（DELETE）；管理 list/detail/care/snooze
- **報平安第二期：排程通知（已上線；Vercel Cron）**
  - `GET /api/cron/safety-reminders/:type`（**Cron 用路徑式** — Vercel Cron 不保留 query string）＋ 舊 `?type=`／POST body 端點保留手動測試；`Bearer <CRON_SECRET>` 驗證（未設 503、錯誤 401）
  - 台北 20:00 催本人（活躍且今日未簽，含當日新加入；文案固定 + `?tab=safety` 連結）；台北 09:00 通知幹部（待關懷人數 + 前 3 筆稱呼 + `?tab=admin` 連結，沒有待關懷不發）
  - 冪等 `safety_notification_logs`（UNIQUE 類型+人+日期，成功才寫）；push 失敗不阻塞、家人永不通知
  - 新增資料表（migration `005_safety_notifications.sql`，已於 Supabase 執行）；`vercel.json` 已加 crons、`.env.example` 已加 `CRON_SECRET`；簽到/加入/退出/待關懷計算零修改
  - 電腦版 admin.html **本期未動**（報平安僅手機 LIFF）
- **報平安第三期：「暫不提醒幹部」（已上線）**
  - `POST /api/admin/safety/:id/snooze`：天數後端寫死 3 天（`SAFETY_SNOOZE_DAYS` 常數），不收前端參數；`snooze_until = 當天+3`，`>= 今天` 即暫停中，到期日當天仍暫停、隔天早上幹部推播自動恢復；要再停必須再按一次，無取消暫停功能
  - 暫停只關閉：待關懷篩選（`needs_care=false`，chip 計數/排序/早上幹部推播都不含）；**晚間催本人照常發**、`missing_days` 照算、名單仍顯示 + amber「通知暫停至 YYYY/MM/DD」chip；電訪/家訪不自動暫停
  - 關懷歷史自動寫 `method='暫停幹部通知'`、`note='至 YYYY/MM/DD（3 天）'`；實作改動集中在 `buildSafetyAdminItem`（+snooze 條件與兩個回傳欄位）與 3 個 select 欄位清單，**簽到/加入/退出/晚間催本人邏輯零修改**
  - migration `006_safety_snooze.sql`（已於 Supabase 執行）：`safety_members.admin_notify_snooze_until date` + `safety_care_logs` method CHECK 放寬三值（DO block 重建）
  - 驗證：單元測試 11/11（+3 跨月/跨年/閏年、到期日當天仍暫停、過期自動恢復、missing_days 不受影響）；新端點無/假 token 401、既有端點回歸 401；liff.html 全部 inline script 語法檢查通過；電腦版 admin.html 本期未動
- **管理端電腦版第二期：報平安管理（已上線，僅改 public/admin.html，後端零修改）**
  - 頂部模組導覽：許願池 | 報平安（segmented tabs，預留政見/行程）；報平安第一次切換才打 API
  - 列表：四組篩選 chips 含計數（暫停中不計入待關懷，後端保證）+ 表格（稱呼/狀態/未簽天數/里民電話/聯絡人/最後簽到/暫停至）+「更新」手動重抓；暫停中的人列上仍顯示（amber 暫停中 chip + 暫停至日期）
  - 詳情（雙欄 3:2）：左欄關懷歷史時間軸（三種 method 徽章）+ 近期簽到 30 筆；右欄會員資訊（里民/聯絡人電話一鍵複製、未簽天數、加入日、最後簽到）+ 標記關懷（已電訪/已家訪 + 備註 ≤200 字）+ 幹部通知卡（暫不提醒幹部 3 天按鈕，confirm 後打 snooze API；暫停中隱藏按鈕顯示到期日）
  - 暫停語義與手機版一致：只關待關懷篩選與早上幹部推播、晚間催本人照常、電訪/家訪不自動暫停、未簽天數照算；已退出會員只可看不可操作（前後端雙重擋）
  - 不做：刪除會員、通知家人、電腦版里民簽到；inline script 語法檢查通過
  - 後續修正（commit `f09f1cf`）：登入／驗證中畫面標題統一「管理後台」；模組分頁切換事件綁定補齊；許願狀態 chips 計數改用 API 回傳**全域 `counts`**（不隨篩選/搜尋/分頁變動）、分頁總數改讀 `data.pagination.total_count`（原誤讀不存在的 `data.total`，會讓「全部」chip 數字跟著篩選跑）
  - 後續修正（commit `21edb59`）：報平安稱呼與許願里民姓名過長時 `max-w-[12rem] truncate` 單行省略 + hover `title` 顯示全名，不再擠壓後方欄位；詳情頁仍顯示完整名稱
- **報平安第四期：「申請＋核准」制（已上線）**
  - 里民端四態：未加入/未通過（表單 + 出生年選填）/ 審核中（不可簽到改資料撤回）/ 已加入（既有行為）；未通過顯示原因可重新申請
  - 管理端（手機 liff.html + 電腦 admin.html 同步）：chips 加「待審核」、pending 列待審核 badge + 申請時間、詳情審核卡（核准/不通過＋原因）、pending 時關懷/暫停唯讀
  - 後端：`POST /api/admin/safety/:id/approve`（pending/rejected → approved、`baseline_date` 重設核准當天、清 reject_reason 與殘留暫停、冪等）與 `POST /api/admin/safety/:id/reject`（僅 pending、reason ≤ 200 字）；裡民 join 改送申請、profile/checkin/membership/care/snooze/兩個 cron 全部加 approved 閘門
  - migration `007_safety_approval.sql`（已於 Supabase 執行）：`safety_members` 加 6 欄（`approval_status` CHECK 三值 DEFAULT `pending`、既有列 backfill `approved`、`applied_at`、`reviewed_at`、`reviewed_by`、`birth_year int`、`reject_reason`）
  - 驗證：`node --check app.js` 通過；admin.html/liff.html 全部 inline script 語法檢查通過（檢查器需先剝除 HTML 註解，否則註解內 `<script>` 字樣會誤判）
- **競選行程載入加速：兩段式＋列表縮圖（已上線）**
  - 後端 `GET /api/events` 支援 `?scope=upcoming`／`?scope=past`（DB 層 `start_at >= / < now` 過濾，等價舊 JS 分流語義含邊界），不帶 scope 維持一次回全部（相容）；upcoming 查詢 `start_at asc`、past 查詢 `start_at desc`
  - `getEventCoverSignedUrl(coverPath, transform)` 加選用 transform 參數：列表（里民端三種 scope）簽**縮圖**（`EVENT_LIST_COVER_TRANSFORM = { width: 1080, quality: 70 }`，Supabase Storage image transform）；**transform 失敗／專案未開自動退回原圖 signed URL**（console.warn，畫面不壞）；詳情 `GET /api/events/:id` 與 lightbox 維持原圖（上傳已壓 maxEdge 1600 WebP，在 1600～1920 帶）；管理端 `/api/admin/events*` 一律原圖未動
  - 前端 `loadEvents` 兩段式：第一段 `?scope=upcoming` 渲染主打＋即將到來（spinner 收、`refreshedAt` 寫入）→ 第二段 `?scope=past` 背景補載（失敗只 `console.warn` 不卡頁、不重複轉圈）；`state.events.pastLoaded` 旗標——空狀態（total==0）必須等第二段完成才顯示；force 重抓兩段都重跑；快取邏輯不變
  - hero 主打封面 img 加 `fetchpriority="high"`（維持 `loading="lazy"`），其餘列表圖不動
  - 驗證：`node --check app.js`＋liff.html 5 個 inline script 通過；scope 分流語義模擬（含 start_at==now 邊界歸 upcoming）與舊行為一致
- **行程詳情封面可點開放大（已上線）**
  - 新增 `#eventCoverLightbox`（z-60 高於行程詳情 z-50）：深色半透明底（`bg-slate-900/85`＋blur）＋置中大圖 `max-h-[88vh] object-contain`（**維持原圖比例**，不裁 16:9）；右上關閉鈕對齊政見關閉鈕規格（44px 白底深紫 X、細紫邊＋輕陰影）
  - 關閉路徑三種＋ESC：點大圖／點遮罩／點 X 都關放大層**回到行程詳情**（不關詳情）；ESC handler 最前面判斷——放大層開著優先關它、不動詳情；`closeEventDetail` 開頭同步收放大層（避免孤兒 lightbox）
  - `renderEventDetail`：有封面時 img 加 `data-event-cover-zoom`＋`cursor-zoom-in`＋右下角極淡「點圖放大」提示；無封面維持不可點
  - 事件委派：`eventDetailContainer` 點擊先攔截 `data-event-cover-zoom`（`stopPropagation` 防冒泡到 modal 遮罩誤關詳情）
  - signed URL 過期／載入失敗：`onerror` 顯示「圖片載入失敗」文字佔位，不整頁壞；關閉時清佔位與 src
  - 相簿這次不支援放大（僅封面）；報名／時間／升起動畫／API 未動
- **行程詳情視窗動畫：對齊政見車窗升起（已上線）**
  - `#eventDetailModal`（行程詳情）加入與政見 `#platformModal` 同一套底部位板動畫：CSS 選擇器從 `#platformModal.platform-modal-anim …` 改為 **`.platform-modal-anim …`（class 化共用）**，行程 modal HTML 掛同一個 class——遮罩淡入 300ms、卡片自螢幕下緣升起 420ms ease-out、關閉 380ms ease-in 滑回後才 `hidden`，零複製數字；政見端 class 名不變（`platform-modal-anim`／`platform-modal-shown`／`platform-modal-closing`），行為完全不變
  - `openEventDetail`：加 wasHidden → 強制 reflow → `platform-modal-shown` 升起；詳情 API 回來 `renderEventDetail` 原地重繪**不重播動畫**（骨架先畫、內容直接補上，封面 img 只在首次渲染出現、不中途拆掉）；收起中途再點開另一場行程自動取消關閉動畫滑回
  - `closeEventDetail`：加 `eventModalCloseTimer`（與政見 `platformModalCloseTimer` 同模式）——滑回底部 380ms 動畫結束才 `hidden`，擋 X／遮罩／ESC 連點
  - 未動：行程內容／報名／時間／封面／API、底部 4 Tab、管理端編輯頁、隱私等其他 modal（仍走 `modal-in`）
- **行程時間時區修復：+8 偏移（已上線）**
  - 現象：管理端 `datetime-local` 設 11:00，里民端顯示 19:00（結束時間同樣 +8）
  - 根因：無時區字串在後端（Vercel＝UTC）被 `new Date()` 當 UTC 存入 timestamptz；顯示端又用本機時區 `getHours()`（里民手機台北 → +8 顯示）
  - 修復（單一來源 Asia/Taipei）：後端新增 `parseEventDateTime()`（app.js，無時區字串補 `+08:00`），`normalizeEventPayload`／`buildEventUpdatePayload` 的驗證與寫入全改走它（輸入 11:00 → 存 `03:00Z`）；`formatEventDateTime`（app.js，LINE 通知文案）改固定台北格式化；liff.html 新增 `parseEventDateTimeValue()`，`formatEventDateTimeDisplay`（列表／詳情／編輯頁 24h 文字）與 `formatEventDateTimeLocal`（編輯頁回填）同樣固定台北。新增行程預設值路徑（`toISOString()` 已帶 Z）原本就正確，未動；upcoming/past／已結束不可報名為絕對時間比較，未動
  - 舊資料：修復前經編輯頁儲存的列已存成 +8 偏移，部署後到編輯頁**逐筆重存**正確時間即可（回填會如實顯示 19:00，改回 11:00 儲存）；不可整批 UPDATE
  - 驗證：實際函式於 `TZ=UTC` 環境模擬——舊行為重現 19:00、新存法顯示 11:00、帶 `Z`／`+00:00` 字串原樣解析、晚上場 19:30 正確、結束早於開始仍擋下
- **政見詳情視窗動畫：底部位板升起／收起（已上線）**
  - 只動 `#platformModal`：HTML 加 `platform-modal-anim`；CSS 用 transition（非 keyframes，中途打斷不跳位）——遮罩淡入 300ms ease-out、卡片 `translateY(100vh)→0` 420ms ease-out；關閉 380ms ease-in 滑回螢幕下緣後才 `hidden`
  - `#platformModal .glass-modal` 覆寫 `animation: none`（停用共用的 `modal-in`，避免 transform 打架）；行程／隱私等其他 modal 不受影響
  - `renderPlatformModal` 僅 `wasHidden` 時觸發升起（詳情 API 回來的原地重繪不重播動畫，避免閃爍）；`closePlatformModal` 用 `platformModalCloseTimer` 擋重複關閉（X／遮罩／ESC 連點），支援收起中途折返（自動取消動畫滑回）
  - 支援 `prefers-reduced-motion`；政見內容、支持按鈕、封面、API、底部 4 Tab 全未動
- **LIFF 啟動頁（splash）放大（已上線）**
  - 只動 `#appSplash` 區塊的 inline style 與 `.app-splash__spinner` CSS，載入邏輯（純 CSS 顯示、主流程淡出移除、8 秒保險絲）與內頁／底部 Tab 未動
  - 尺寸：頭像 72→**96px**（漸層圈 padding 3→4px、白底內圈 5→6px 等比）、主標「幸福正砂 ‧ 曾思容」18→**24px**、副標「正砂里長候選人」12→**15px**、spinner 26→**34px**（邊 3→4px）、「載入中…」13→**14px**；置中、圓形、紫／白配色維持
- **政見詳情封面閃爍修復（已上線）**
  - 現象：點卡升起時封面已在，詳情 API 回來整卡重繪把 img 節點銷毀重載 → 封面「出現→空白→再載入」
  - 修復（`renderPlatformModal`，改法 A 非破壞式更新）：封面以**去 query 的路徑**（`new URL(src).pathname`）比對——詳情 API 的 signed URL 每次 token 都不同，同一張圖不動 img 節點，真的換圖才重建；圖示以 signature 比對不重複重建；標題／正文／支持數維持 textContent 更新。`openPlatformModal` 的「快取先畫骨架 → 詳情補文字」流程與 API 契約未動
- **政見詳情關閉按鈕樣式改善 + 頁面大標文案更新（已上線）**
  - 關閉鈕（`#closeModalButton`，僅 #platformModal）：32→**44px**（`h-11 w-11`＋flex 置中、`shrink-0` 防壓縮）、X 圖示 `h-5 w-5` 深紫 `text-violet-950`（原淡灰）、`bg-white/95`＋`ring-1 ring-violet-200/80` 細紫邊＋`shadow-md` 輕陰影；hover `bg-violet-50` 微加深、`active:scale-95` 按下輕縮；位置維持標題列右側（封面與標題列交界）；行程／隱私等其他 modal 關閉鈕未動
  - 核心政見頁大標（liff.html 唯一一處，DB 的 title/content 未動）：改為「以超高的執行力，落實每一件重要的事」
- **顯示名稱改版：許願池 → 有事找里長（已上線）**
  - 只改人看得到的中文文案；API 路徑／資料表／`?tab=wish`／bucket `wish-photos`／程式碼識別字（wish、feedback）全部不變，無 migration
  - 裡民端（liff.html）：底部 Tab「有事找里長」、面板標籤與分段「我要反映／我的案件」、送出中／成功橫幅／toast、三組空狀態文案、詳情「里民心聲」標籤里民端保留
  - 管理端：liff 盾牌模組名「反映管理」＋詳情內容標籤「反映內容」；admin.html header／模組分頁「有事找里長」＋列表欄位「反映內容」＋空狀態與刪除文案
  - 後端訊息（app.js）：feedback 相關 API 回傳 message 全部改「反映」用語；行程通知按鈕與相關訊息改「通知曾反映過的里民」；邀請文案（webhook 預設回覆）改「有事找里長」表單
  - LINE webhook 關鍵字：新增「找里長」「有事找里長」，舊「許願池」「表單」保留可用
- **管理員通知第一期：後台紅點＋Email 通知（本次變更：2026-09-25 起 digest 改即時 Email）**
  - 寫入（app.js 三處、fire-and-forget 不擋里民主流程）：`POST /api/feedback` → `feedback_new`（摘要＝稱呼≤20字＋內容前40字，**不放完整電話**）、`POST /api/safety/join` → `safety_pending`、`POST /api/events/:id/rsvp` → `event_rsvp`；每日簽到／取消報名／狀態變更／幹部操作不寫不寄
  - 通知 API 四支（皆 requireAdmin）：list（`unread=1`/`limit`，items 附 `is_read`＋`unread_count`）、`unread-count`、`:id/read`（upsert 冪等、404 檢查、回新 `unread_count`）、`read-all`（diff 未讀批次 upsert）
  - 前端鈴鐺（liff.html 盾牌管理首頁 header ＋ admin.html header，桌面版為下拉面板、點外部收起）：紅點（>0 顯示、>99「99+」）、未讀列表（中文類型＋摘要＋相對時間、摘要 escapeHtml）、點擊＝標已讀＋導向（新反映→反映詳情；待審核→報平安該筆詳情；行程→liff 開該場編輯、admin.html 無行程模組提示改用手機盾牌端；已讀失敗不擋導向）、全部已讀、45 秒＋focus／visibility 輪詢紅點；**底部維持 4 Tab 未動**
  - **即時 Email（2026-09-25 變更，取代原每日 digest）**：`insertAdminNotification` 寫入成功後立刻呼叫 `sendAdminNotifyEmail(title, summary)` 逐封寄 `ADMIN_NOTIFY_EMAILS`（Resend `POST /emails`）；**已從 20:00 催簽 cron 移除 `sendAdminNotifyDigest`**（cron 回到純催簽）；主旨「【幸福正砂】新反映：摘要前 30 字」式、正文附後台連結；寄件人 `ADMIN_NOTIFY_FROM`（自有網域 `notify@mail.zhengshavil.com` 已驗證）、Reply-To `ADMIN_NOTIFY_REPLY_TO`（選填，有設才帶）；**無 `RESEND_API_KEY`／收件人空／寄信失敗 → 只 log 不報錯、不擋里民 201**
  - migration `008_admin_notifications.sql`（已於 Supabase 執行；repo 補存同內容冪等版）：`admin_notifications`＋`admin_notification_reads`（`UNIQUE(notification_id, line_user_id)`）
  - `.env.example` 已加 `RESEND_API_KEY`／`ADMIN_NOTIFY_EMAILS`／`ADMIN_NOTIFY_FROM`／`ADMIN_NOTIFY_REPLY_TO`；Vercel 環境變數需手動補上
- **行程報名名單（2026-09-25）**：`GET /api/admin/events/:id` 回傳加 `rsvps[]`（`line_user_id`/`display_name`/`phone`/`created_at` 新到舊；姓名與電話逐欄優先報平安〔`left_at IS NULL`，不看 approval_status〕→ 該 user 最近一筆 `user_feedback` → null；查詢失敗 `rsvps=[]` 不 500；無新表）；liff.html 行程編輯頁「報名人數」卡內加報名名單（空＝「尚無人報名」；有＝稱呼〔無則「未留姓名」〕＋電話一鍵複製〔`data-event-rsvp-copy`，渲染後逐鈕綁定〕＋報名時間〔`formatEventDateTimeDisplay` 台北 24 小時〕；名單最長 max-h-64 可捲動）；**此頁不做取消別人報名**；里民報名/取消、通知、時區、admin.html 皆未動
- **管理端電腦版第三期：競選行程模組（2026-09-25，本次變更，僅改 public/admin.html，後端零修改）**
  - 導覽：header 模組分頁加「競選行程」（與有事找里長、報平安並列）；`switchModule()` 加 events 分支＋**惰性載入**（第一次切換才打 `GET /api/admin/events`）
  - 列表：表格欄位＝標題（`max-w-[18rem] truncate`＋`title` 全名）/時間/地點（truncate＋title）/上架 badge/報名人數；整列點擊進詳情；空狀態「尚無行程」；更新按鈕重抓
  - 詳情（`renderEventDetail()` 雙欄）：左＝標題/時間區間/地點/摘要/完整內容/封面（可點開原圖）/相簿（可點開）/影片連結；右＝上架狀態、報名人數、報名名單（同份 `data.rsvps`：稱呼或「未留姓名」、電話 `data-copy-text` 委派 `copyTextToClipboard`、報名時間台北 24 小時、新到舊、max-h-[28rem] 可捲動）
  - 新增 `formatEventDateTimeDisplay()`（admin.html 版）：固定台北 +8 用 UTC getter 格式化 24 小時制，不隨裝置時區變動；既有 `formatDateTime()`（裝置本地時區）保留給非行程欄位
  - 通知導向同步：admin.html 通知面板點「行程新報名」改為切 events 模組＋開該場詳情（原為提示改用手機盾牌端）
  - **本期不做**：新增／刪除／編輯文案／上傳封面相簿／取消別人報名／LINE 通知按鈕（列表與詳情頁均有文字提示至手機盾牌管理操作）；API 契約、liff.html、里民報名、401/403 處理、chips 計數、許願與報平安流程皆未動
- **admin.html 手機分流（2026-09-25，僅改 public/admin.html，app.js 零修改）**
  - 背景：管理員通知信連結 `https://zhengsha.vercel.app/admin.html` 在手機開啟會擠版（電腦版後台無 RWD）；改由 admin.html 自動分流，信裡連結不變
  - `bootstrap()` 在 LIFF init 前同步判斷 `isMobileDevice()`（寬度 < 768 或手機 UA：`/Android|iPhone|iPad|iPod|IEMobile|Opera Mini|Mobile/i`）→ `redirectToMobileAdmin()`：顯示轉址提示 → 抓 `GET /api/client-config` 的里民 `liffId` → `location.replace('https://liff.line.me/<liffId>?tab=admin')`（管理員 → 盾牌管理首頁；非管理員 → liff.html 既有邏輯自動導回 platforms，與既有 `?tab=admin`／盾牌入口相容）；抓不到 `liffId` 顯示「無法開啟手機版，請改用電腦前往管理後台」
  - 寬度 ≥ 768 且非手機 UA → 電腦版流程完全不變；判斷在任何畫面渲染前執行，不閃版
  - **本期未做**：admin.html 整套 RWD；寄信時機、紅點、里民流程皆未動
- **通知信深連結：點信直接進對應模組該筆（2026-09-25，app.js＋admin.html＋liff.html）**
  - app.js：新增 `ADMIN_NOTIFY_REF_MODULES` 對照（`user_feedback`→feedback／`safety_members`→safety／`campaign_events`→events）與 `buildAdminNotifyLink(refTable, refId)`；`sendAdminNotifyEmail` 加第三個選填參數 `linkUrl`（沒帶 fallback 原網址），正文後台連結改為 `admin.html?module=X&id=Y`；寄信時機／摘要規則／fire-and-forget 不變
  - admin.html（電腦）：`bootstrap()` 登入成功後 `readAdminDeepLinkParams()`（search＋hash、module 白名單三值、id 正整數）→ `switchModule(module || 'feedback')` → 有 id 開對應詳情；id 不存在／失敗由既有 open*Detail handler toast＋回列表不白屏；沒帶 id 只切模組；feedback 列表維持登入後必載
  - admin.html（手機分流）：`redirectToMobileAdmin()` 把 module/id 原樣接到 `liff.line.me/<liffId>?tab=admin&module=…&id=…`
  - liff.html：`checkAdminIdentity()` 確認管理員＋`?tab=admin` 後讀 `readAdminDeepLinkParams()` → `openAdminDetail`／`openAdminSafetyDetail`／`openAdminEventEdit`（皆獨立 by-id 抓資料，不依賴列表）；沒帶 module 開管理首頁（相容舊連結與盾牌入口）；非管理員維持導回 platforms
  - 通知鈴鐺：admin.html `navigateToNotifyTarget` 與 liff.html `navigateToAdminNotifyTarget` 原本就能導到對應筆，本期未動
- **公布欄模組（2026-10-08，里民端展示用；?tab=bulletin 獨立頁，選前不進底部導覽）**
  - **migration `009_bulletin_posts.sql`（⚠️ 尚未於 Supabase 執行，需手動執行後功能才有資料）**：建 `bulletin_posts` 表（title/category〔CHECK 五值〕/summary/content/is_pinned/is_published/expires_at/created_at＋listing 索引）；DO block 放寬 `admin_notifications.type` CHECK 為四值（加 `bulletin_new`，冪等 DROP+ADD）；seed 3 則上架範例（緊急〔置頂〕／垃圾回收／其他，僅空表插入）
  - API（app.js）：里民 `GET /api/bulletin`（**公開免驗證**，僅上架且未過期，置頂在前，回全文）；管理四支（GET 全含未上架已過期／POST／PATCH 選擇性更新〔expires_at 空字串=清空〕／DELETE，皆 requireAdmin）；`ADMIN_NOTIFY_REF_MODULES` 加 `bulletin_posts → bulletin`
  - 里民端（liff.html）：`bulletinPanel`（chips 全部＋五分類純前端過濾、卡片列表、詳情 modal、空狀態「目前沒有公告」）；`TAB_KEYS`/`PUBLIC_TAB_KEYS` 加 bulletin、`loadTabDataForCurrentTab` 惰性載入；**底部 4 Tab 未動、圖文選單未加**
  - 管理端：liff.html 盾牌第 5 張模組卡＋列表/編輯頁（新增/修改/上下架/置頂/分類/到期日/刪除，busy 態防重複提交）；admin.html 第 4 個模組分頁＋表格＋編輯 modal（`switchModule` 惰性載入、401/403 沿用既有處理）；四個 switch 函式同步隱藏 bulletin views
  - 通知：`bulletin_new`（新增即上架／未上架→上架轉換時寫入＋寄信）；兩端鈴鐺中文標籤「公布欄新公告」＋點擊導向開該則編輯；深連結 module 白名單（admin.html＋liff.html）加 bulletin；**既有三類通知邏輯零改動**
  - 到期日時區：沿用行程慣例（datetime-local 補 `+08:00` 存 timestamptz、`formatEventDateTimeLocal` 回填）
  - **本期未做**：進底部四格（選後才做）、圖文選單入口、補助申請線上送件、公告附圖、里民端分頁
- **瀏覽紀錄（2026-10-09：誰、何時、進了哪個分頁；不做地圖／熱點／停留時間）**
  - **migration `010_page_views.sql`（⚠️ 尚未於 Supabase 執行，需手動執行後功能才有資料）**：建 `page_views` 表（line_user_id/page_code〔CHECK 11 個頁面代碼〕/created_at）＋三索引（recent 供最近 50 筆、dedup 供同人同頁 5 分鐘去重、today 供今日統計）
  - API（app.js）：`POST /api/page-views`（body 只帶 `page`；authenticateLineIdentity 以 verify 的 sub 為準；`admin_*`/`admin_home` 頁碼加驗 requireAdmin；同人同頁 5 分鐘內已有紀錄略過仍回成功；失敗只 log 不擋前端）；`GET /api/admin/page-views`（requireAdmin；各時段〔今天/本週/本月/總計，同人同頁 5 分鐘只算一次〕各頁次數＋最近 50 筆；姓名解析三層：報平安稱呼→最近一筆反映姓名→**好友名單 LINE 顯示名稱（line_friends.display_name，2026-10-10 加入；查詢失敗只 log 不影響主流程）**→「未留姓名」；**不回傳 line_user_id**）
  - liff.html：`switchTab()` 掛 `trackPageView()`（platforms/intro/wish/schedule/bulletin/safety＋admin→admin_home，含初始載入；未登入／測試模式不送；fire-and-forget 靜默失敗）；盾牌第 6 張模組卡＋`adminPageViewsView`（今日 11 格次數＋最近 50 筆：時間〔台北 24h MM/DD HH:mm〕／姓名／頁面，不開個資頁）；五個既有 switch 函式同步隱藏 pageviews view
  - admin.html：`trackAdminPageView()`（authedFetch fire-and-forget）；`showScreen('app')` 後記 `admin_home`；nav tab 主動點擊切換模組時記 `admin_feedback`/`admin_safety`/`admin_events`/`admin_bulletin`（初始載入／深連結不自動記；瀏覽紀錄頁本身不記）；第 5 個分頁「瀏覽紀錄」（`switchModule` 惰性載入 `loadPageViewsList`，401→handleRelogin／403→denied 沿用既有模式）
  - **不寫管理員通知／不寄 Email／不進紅點**；底部 4 Tab 未動
  - **session 合併呈現（2026-10-09 同日追加）**：管理端清單改「一次瀏覽一列」——後端 `GET /api/admin/page-views` 撈最近 500 筆原始記錄，同人相鄰兩筆間隔 ≤30 分鐘合併為一個 session（`PAGE_VIEW_SESSION_GAP_MS`），取最新 50 個 session 回傳（含 `views` 明細）；今日次數維持各頁原始次數；兩端點列開詳情 modal（依時間列頁面）、關閉回清單；寫入（POST）與 5 分鐘去重未動
  - **停止記錄管理頁（2026-10-09 再追加）**：`PAGE_VIEW_CODES` 移除 `admin_home`/`admin_*` 五碼（POST 打了回 400），移除 requireAdmin 寫入分支；liff.html `switchTab()` 不再回報 admin tab；admin.html 移除 `trackAdminPageView()` 與進後台／切分頁的追蹤；GET 查詢（今日統計＋sessions）`.in('page_code', PAGE_VIEW_CODES)` 濾掉舊管理頁紀錄（DB 保留不刪）；今日次數卡兩端改 6 格里民端分頁
- **官方帳號好友名單（2026-10-10：line_friends 表＋webhook follow/unfollow＋管理端兩處查看；里民端零改動）**
  - **migration `011_line_friends.sql`（⚠️ 尚未於 Supabase 執行，需手動執行後功能才有資料）**：建 `line_friends` 表（line_user_id UNIQUE/display_name/phone/joined_at/left_at/source CHECK 兩值）＋listing 索引；四表（page_views/user_feedback/safety_members/event_rsvps）回補舊人——最早出現時間為 joined_at、姓名電話同瀏覽紀錄解析序（報平安未退出→最近一筆反映）、來源 `曾使用頁面`、`ON CONFLICT DO NOTHING` 冪等
  - webhook（app.js `handleEvent` 開頭分流，`!lineClient` 檢查之前）：`follow` → `recordFriendFollow`（upsert onConflict line_user_id；getProfile 抓 displayName 失敗只 warn；重新加入清 left_at；payload 不帶 phone 保留舊值）；`unfollow` → `recordFriendUnfollow`（只填 left_at、僅對 left_at IS NULL 的列）；失敗只 log 不 500（LINE 會重送）
  - API：`GET /api/admin/friends?q=`（requireAdmin；q 搜尋 display_name/phone ilike、sanitize `(),%`；最多 500 筆 joined_at 新到舊；不回 line_user_id）
  - liff.html：盾牌第 7 張模組卡＋`adminFriendsView`（搜尋框 400ms debounce＋返回/更新鈕＋卡片列表：姓名/來源 badge/已退出 badge/電話/加入時間）；六個既有 switch 函式同步隱藏 friends view
  - admin.html：第 6 個分頁「好友名單」＋表格（姓名 truncate/電話 tabular-nums/加入時間/來源 badge/狀態 badge；已退出列 opacity-60）＋搜尋 400ms debounce；`switchModule` 惰性載入（401→handleRelogin／403→denied 沿用既有模式）
  - **LINE Developers 需確認設定**：Messaging API channel →「Messaging API 設定」→ Webhook URL 填 `https://zhengsha.vercel.app/webhook`＋開啟「Use webhook」；Vercel 環境變數需有 `LINE_CHANNEL_SECRET`（驗簽）與 `LINE_CHANNEL_ACCESS_TOKEN`（getProfile 抓名稱）
  - **本期未做**：封鎖（block）事件、好友數統計、匯出
- **管理端名稱前 LINE 頭像（2026-10-11；follow 存 picture_url＋五個管理模組顯示頭像；里民端零改動）**
  - **migration `012_line_friends_picture.sql`（⚠️ 尚未於 Supabase 執行）**：`line_friends` 加 `picture_url` text 欄位（冪等 ADD COLUMN IF NOT EXISTS）
  - webhook follow：`recordFriendFollow` getProfile 一併取 `pictureUrl` 存入（失敗只 warn；不送則保留舊值）
  - 後端：共用 helper `buildFriendAvatarMap(userIds)` 撈 `line_friends.picture_url`（查詢失敗回空 Map 不影響主流程）；五個管理 API 附 `avatar` 欄位——feedback 列表/詳情、safety 列表/詳情、events 詳情 `rsvps`、page-views `sessions`、friends 列表（`avatar`=picture_url）
  - 前端兩端共用 `renderAvatarHtml(avatarUrl, rawName, sizeClass)`：有頭像用 `<img>`（referrerpolicy="no-referrer"），沒有用名字第一個字灰圓底（無名稱顯示 `?`）；顯示位置——有事找里長列表/詳情、報平安名單/詳情、行程報名名單、瀏覽紀錄列表/詳情、好友名單
  - **頭像來源限制**：僅 follow 事件寫入 line_friends 的人有頭像；舊資料/未加好友者顯示名字第一個字
- **瀏覽紀錄訪客自動補進好友名單（2026-10-11；解決 LIFF 訪客「未留姓名」）**
  - 問題：只開過頁面的訪客（沒加報平安、沒填有事找里長、也沒被 follow webhook 記到〔如 webhook 上線前就加好友、或「曾使用頁面」回補之後才首次瀏覽〕）在瀏覽紀錄三層姓名解析（報平安→有事找里長→line_friends）全落空，顯示「未留姓名」
  - 後端 `POST /api/page-views`：寫入成功後呼叫 `capturePageViewVisitor(lineUserId, tokenPayload)` 把訪客補進 `line_friends`——名稱/頭像取自 LINE ID Token 驗證回應的 `name`/`picture`（後端已驗證）、來源「曾使用頁面」、`ON CONFLICT DO NOTHING`（不覆蓋 webhook「加入好友」既有列、不清 `left_at`）、失敗只 log 不影響瀏覽紀錄寫入
  - 一次性回補：10/11 首位此情形訪客（U2f2e52f3…）已用 getProfile 資料手動補入 line_friends（joined_at=最早瀏覽時間），該筆瀏覽紀錄現可顯示「Lee Li❤曉莉」
- **圖文選單動態回覆（2026-10-20：rich_menu_contents 表＋webhook 關鍵字＋管理端「動態回覆」模組；里民端零改動）**
  - **migration `013_rich_menu_contents.sql`（✅ 已於 Supabase 執行）**：建 `rich_menu_contents` 表（id bigserial PK/type text〔存小寫〕/title text 可空/content text/is_active bool 預設 true/updated_at timestamptz 取最新用/created_at）＋索引 `(type, is_active, updated_at DESC)`；同一 type 可多筆，查詢取 `is_active=true` 且 `updated_at` 最新一筆
  - webhook（app.js `handleEvent` message 分支，關鍵字比對前已 trim）：文字訊息完全等於 `停水停電` → `type='outage'`（映射表 `RICH_MENU_KEYWORD_TYPES`，之後加新關鍵字加這裡；`垃圾車` 已於 2026-10-20 移出此映射、改走下方「垃圾車查詢」路段流程）；命中 → `buildRichMenuReplyText` 查最新啟用一筆 → 有資料回「標題\n內容」（無標題只回內容；組合後 >2000 字截斷），查無回「目前尚無最新公告」；整段 `return await`＋try/catch，失敗只 log 不 500（不影響 ping/表單/許願池等其他關鍵字與 fallback）；舊 postback 路徑（`replyRichMenuPostback`：解析 `postback.data` 的 type）保留相容但不會被觸發
  - 管理 API（requireAdmin，type 一律 normalize 成小寫）：`GET /api/admin/rich-contents`（全列表含停用，type 升序→updated_at 降序）、`POST`（驗證：type ≤50 字必填、content ≤2000 字必填、title ≤100 字選填；is_active 預設 true）、`PATCH /:id`（部分更新；任何更新一律 bump updated_at——作為「取最新」依據，編輯舊內容會讓它變成回覆的那筆）、`DELETE /:id`（404 檢查沿用 bulletin 模式）
  - admin.html：第 7 個分頁「動態回覆」（zap 圖示）＋表格（類型 badge+代碼/標題/內容摘要 truncate max-w-[26rem]/啟用 badge/更新時間/操作=啟用停用+編輯）＋modal 表單（type 用 input+datalist 下拉建議 garbage/outage 可自由輸入；content textarea maxlength 2000；is_active checkbox；編輯模式顯示刪除鈕 window.confirm）；深連結 `?module=rich` 已加入白名單；`switchModule` 惰性載入
  - liff.html 手機盾牌：管理首頁第 8 張模組卡＋`adminRichListView`（卡片列表：類型/代碼/啟用 badge/標題/摘要 line-clamp-2/更新時間/啟用+編輯按鈕）＋`adminRichEditView`（同 admin.html 欄位）；七個既有 switch 函式同步隱藏 rich views；深連結 `?tab=admin&module=rich&id=…` 進編輯（openAdminRichEdit 先確保列表已載）
  - **LINE Official Account Manager（✅ 已由使用者設定）**：圖文選單按鈕動作用「文字」——垃圾車按鈕內容填 `垃圾車`、停水停電按鈕內容填 `停水停電`（使用者點按鈕 → 聊天室送出該文字 → webhook 依關鍵字回覆最新內容）
  - **本期未做**：Flex Message、開 LIFF、主動推播（僅點選單時回覆）
- **垃圾車查詢（2026-11-12 第七期：改用 Flex Message 圖卡呈現——第一層路線選擇 Carousel（路線名＋第一站時間＋箭頭）、第二層路線清運時刻圖卡（全部清運點列表＋狀態判定黃底標示）；2026-10-29 第六期：特殊日期分「停運/增班」兩種——增班填第一點時間自動推算全部清運點、查詢顯示原趟次＋增班趟次；第五期：到達時間加日期星期、清運結束/特殊停運改顯示最近清運日；第四期 Quick Reply 改 postback，對話框顯示名稱而非內部指令；2026-10-28 第三期改兩層選擇 — 路線別名 → 清運點 → 到達時間；第二期改用基隆市官方路線資料、第一期 2026-10-20 手動時間表模型已淘汰）**
  - **資料模型**：`garbage_routes`（路段：`code` 路線代碼如 `34-1`、`alias` 路線別名可空〔里民端按鈕顯示，未填 fallback 用 name〕、`recycling_days integer[]` 回收日、`off_days integer[]` 休運日預設 `{0,3}`＝週日週三）＋`garbage_stops`（清運點：route_id FK CASCADE、stop_code 官方編號、name、alias 別名可空、longitude/latitude、arrival_time `HH:MM`、is_zhengsha 正砂里標記、sort_order、is_active；`UNIQUE(route_id, stop_code)`）＋`garbage_special_dates`（特殊日期：`kind`＝'off' 停運／'extra' 增班、`extra_first_time` 增班第一點時間 `HH:MM`；`UNIQUE(route_id, special_date)` → 同路段同日停運/增班互斥）。**語意**：每天清運（休運日除外）；回收日（如 1,4,5＝週一四五）加註有資源回收車；清運點保留官方路線完整點（含正砂里以外，方便推估車位置）；**第七期起里民端圖卡列出全部清運點**（不再只列 is_zhengsha）
  - **migration `015_garbage_official_routes.sql`（⚠️ 需手動於 Supabase SQL Editor 執行後功能才有資料；冪等可重跑）**：刪測試路段（正砂路、中正路）→ DROP `garbage_schedules`（第一期每週時間表，已被取代）→ routes 加 code/recycling_days/off_days 三欄 → 建 `garbage_stops` ＋索引 → seed 三條官方路線（34-1 中正區正榮街 15 點、37-1 中正區祥豐街 13 點、38-1 中正區豐稔街 13 點，回收日 {1,4,5}、休運日 {0,3}）＋41 個清運點含經緯度與預估到達；正砂里共 16 點（34-1：1345–1349；37-1：1450–1452；38-1：1470–1477）；seed 用 `WHERE NOT EXISTS`＋`ON CONFLICT DO NOTHING` 可重跑
  - **migration `016_garbage_route_alias.sql`（⚠️ 需手動於 Supabase SQL Editor 執行；冪等可重跑）**：routes 加 `alias text` 可空＋seed 預設別名（34-1→正榮街、37-1→祥豐街、38-1→豐稔街；只填空白不覆蓋後台已填值）
  - **migration `017_garbage_special_kind.sql`（⚠️ 需手動於 Supabase SQL Editor 執行；冪等可重跑）**：special_dates 加 `kind text NOT NULL DEFAULT 'off'`（CHECK 限 off/extra；既有資料自動歸為停運）＋`extra_first_time text` 可空（增班第一點時間）
  - webhook（app.js，**第七期 Flex 圖卡兩層**）：
    - **第一層**：`垃圾車`（關鍵字或圖文選單送出文字）→ Flex **單一 bubble、每路線一張緊湊卡直排**（名稱 **lg 粗體** `flex:1`＋`wrap:true`＋箭頭 **`flex:0`**——⚠️ horizontal box 內 text 預設 flex=1 會與名稱平分寬度，箭頭必須明確 flex:0 只佔內容寬，名稱才有全寬〔先前 lg 換行的真正根因〕；第一站名稱下方小字；2026-11-12 多次調整：Carousel→直排大卡→三卡並排太窄→緊湊直排→補 wrap→字級縮小→flex:0 根因修復後恢復 lg）：淡綠底 `#E9F5EE`＋頂部小標題「🚚 請選擇垃圾車路線」＋vertical box（spacing sm）內每路線一張白卡（圓角 lg、淺綠邊框 `#BBE3CC`、**整卡可點** postback：`data`＝`垃圾車|{路線ID}`、`displayText`＝「垃圾車 {別名}」）——卡內：上排＝路線別名（lg 粗體深綠 flex:1 wrap）＋右「›」（lg flex:0），下排＝「🚚 第一站 HH:MM」（xs 粗體綠）；**第一站＝該路線「正砂里」清運點中 sort_order 第一個有 arrival_time 的點**（無正砂里點退回全路線首點；例 34-1＝18:00 中正路364號，非全路線首站 17:20 東明路77巷；⚠️ L1 stops select 需含 `is_zhengsha`）；超過 12 條路線退回純文字列表（單 bubble 高度限制）；**圖示用 🚚**（🚛 在多數平台顯示藍色，🚚 為黃色卡車）
    - **⚠️ Flex 必須明確帶 `type: 'box'`（2026-11-12 上線首日教訓）**：bubble 的 header/body/footer 容器若省略 `type: 'box'`，此頻道的 LINE API 驗證會回 400「invalid property /body」→ `replyMessage` reject → handleEvent catch 吃掉 → **里民完全收不到回覆（靜默）**；已全部補上，且兩層 Flex 回覆皆包 try/catch：失敗時 log 並退回純文字（第一層＝路線列表、第二層＝路線名＋狀態＋日期＋全部清運點時刻），確保不再靜默；**同日第二個教訓**：第二層清運點查詢 `.select('id, name, alias, arrival_time')` 漏選 `is_zhengsha` → 過濾正砂里點時全為 undefined 全被濾掉 → 誤報「此路線目前沒有正砂里清運點」——**code 有用的欄位一定要進 select**；**同日第三個教訓（排版根因）**：horizontal box 內子元件 **flex 預設值＝1**（官方 flex-message-layout 文件：「The default value of the flex property is 1」；設 0 才是隻佔內容寬）——沒設 flex 的 text 會與設 flex:1 的兄弟**平分寬度**而非隻佔自身內容寬。曾造成：L2 時間欄佔一半寬 → 長清運點名稱被擠成兩行（時間從卡片 48% 處開始）；L2 header 圖示與標題平分 → 標題被推到右半看似置中；L1 名稱與「›」平分 → lg 名稱換行（當時誤判為字級太大）。**修正：凡要「內容寬度」的子元件一律明確 `flex: 0`**（L1 箭頭、L2 header 圖示、L2 時間欄皆已加）；驗證工具：抽 app.js 垃圾車區塊餵 seed 假資料組出實際 Flex JSON → 打 LINE 官方 `POST /v2/bot/message/validate/reply`（純驗證不發送；.env 的 channel token 即可用），**假 Supabase 必須模擬 select 欄位投影**（只回 select 的欄位，否則抓不到漏選欄位的 bug），七種情境（L1 橫排卡／notYet／running／ended／weeklyOff／specialOff／extra）全數通過才算過
    - **第二層**：`垃圾車|{路線ID}`（postback.data 或直接輸入）→ 該路線清運時刻 **Flex bubble（只列正砂里清運點**——`displayStops = stops.filter(is_zhengsha)`；**狀態判定、第一站、增班推算皆以該路線「全部清運點」趟次為基準**——`buildRows(stopList, dayOfWeek, special)` 參數化：狀態用 `buildRows(stops,…)`、顯示用 `buildRows(displayStops,…)`；`computeGarbageExtraArrival` 傳全部點、基準＝路線第一個有時間的點）：綠色 header（🚚 **xl `flex:0`**＋路線名 **lg `flex:1`**，padding 14px 垂直置中——圖示 flex:0 只佔內容寬，標題緊跟圖示**靠左不斷行**；先前 md 仍斷行/看似置中的根因＝圖示預設 flex:1 與標題平分寬度）→ 狀態徽章（圓角彩底粗體）→ 日期行 →（回收日註記）→ 正砂里清運點列表（**地點左（名稱 flex:1 佔滿剩餘寬）、時間 `flex:0` 內容寬靠右、深綠 `#166534`**——時間不設 flex 會預設 1 與名稱平分→長名稱被擠兩行；無時間顯示「未定」；**緊湊行距**：行 padding 6px＋列表 spacing xs＋列表 margin md 與狀態區隔；⚠️ horizontal box 內 text **不可帶 `align`**（LINE 會回 400 invalid property，靠 flex 佈局推右即可）、body paddingAll 20px）→ footer 淡灰小字（`#B0B7C3`）「時間僅供參考，實際以現場為準」。**狀態判定**（`determineGarbageDayStatus` 純函數，輸入＝**全部清運點**該日趟次＋台北現在 HH:MM）：①今天停運（kind='off' 最優先）→ 玫瑰底「⛔ 今天停運（note）」＋下一個清運日時刻 → ②今天休運 → 灰底「💤 今天休運（休運日：…）」＋下一個清運日時刻 → ③尚未發車（now < 路線第一班）→ 琥珀底「⏳ 尚未發車，第一站 HH:MM」＝**路線第一站（如 34-1 17:20 東明路77巷，非正砂里首站）**＋黃底標正砂里列表第一點 → ④清運中 → 綠底「🚚 清運中，下一站約 HH:MM」＝**正砂里下一個未過班次**＋黃底「▶」標該點（正砂里全過但路線未完 → 「🚚 清運中（正砂里段已通過）」無黃底；已過班次變淡灰）→ ⑤路線全部趟次已過 → 灰底「✅ 今日清運已結束」＋日期行 margin md 多留白＋下一個清運日時刻（明天停運加註）；**增班日**→ 原趟次（深綠）＋「增班 HH:MM」（琥珀 #B45309）並列，狀態含增班趟次；**下一個清運日**（`findNextGarbageCollectionDay`，跳過停運與休運日、增班日可為候選、最遠 31 天）；查無路段回「查無此路段，請重新選擇」；`handleEvent` postback 分支先試 `replyGarbageKeyword`
    - **舊按鈕相容**：`垃圾車點|{清運點ID}`（舊對話紀錄裡的 Quick Reply 仍可點）→ `replyGarbageStopDetail` 純文字回覆單點到達時間（第五/六期邏輯完整保留，新流程不再產生此指令）
    - helper：`garbageRoutePublicLabel`/`garbageStopPublicLabel`（別名優先）與管理端 `garbageRouteLabel`（code＋name）分流；`computeGarbageExtraArrival`（增班推算：第 i 點＝extra_first_time＋間隔，跨日/無時間回 null——查詢端動態計算，清運點時間修改後自動同步）
  - 管理 API（requireAdmin）：路段 CRUD/move select 加 alias（POST/PATCH 可設定，≤50 字）；清運點 `GET/POST /api/admin/garbage/routes/:id/stops`（POST sort_order 接尾；stop_code 重複回 409）、`PATCH/DELETE /api/admin/garbage/stops/:id`、`POST /api/admin/garbage/stops/:id/move`（up/down 交換＋重整，回全列表）；驗證：stop name ≤100 必填、alias ≤100、arrival_time 需 `HH:MM`、經緯度範圍 -180~180/-90~90；特殊日期 `GET/POST /api/admin/garbage/special-dates`＋`PATCH/DELETE /:id`（select/insert/update 皆含 kind, extra_first_time）：kind 只允許 'off'/'extra'（新增預設 off；PATCH 未帶 kind 沿用現值不誤清）、增班 extra_first_time 必填 `HH:MM` 且後端另驗證該路段第一個啟用清運點已有 arrival_time（否則 400「尚無法推算增班時間」）、增班時 time_text/location_text 後端強制清 null、停運時 extra_first_time 清 null、同路段同日 409（UNIQUE 保證停運/增班互斥）；（**2026-10-29 修復**：新增特殊日期前端漏帶 `route_id`——admin/liff 的 save 現在 POST 時補 `route_id`，PATCH 不帶；錯誤訊息區分「缺少路段編號。」與「路段編號不正確。」）
  - admin.html：垃圾車分頁——路段表（「{code} {name}」＋第二行 ♻ 回收/休運）＋路段 modal（name/code 網格＋**alias 別名欄位**＋回收日 violet/休運日 amber 各 7 顆 chip）；「清運點」modal（表格：排序/名稱＋別名或編號/預估到達/正砂里 badge/狀態＋inline 表單：名稱/別名/官方編號/預估到達/經緯度/正砂里/啟用＋刪除＋「改為新增」reset）；「特殊日期」modal（**kind 下拉（停運/增班）切換欄位**：增班顯示「第一個清運點到達時間」type=time、隱藏時間/地點；停運相反；列表日期欄加「增班 amber／停運 slate」badge、增班時間欄顯示「第一點 HH:MM 起」）
  - liff.html 手機盾牌：路段編輯表單同步（name/code＋**alias 別名欄位**＋兩組 chip）；`stopsList`（清運點卡片列表）＋`stopEdit`（表單同 admin.html）視圖；`switchAdminGarbageView` 六視圖（list/routeEdit/stopsList/stopEdit/specialList/specialEdit）；`specialEdit`（**kind 下拉切換同 admin.html**；列表卡片日期旁加 kind badge、增班顯示「第一點 HH:MM 起」）
  - **未做**：官方即時位置、地圖、LIFF 垃圾車頁（第七期明確不做）；定位推估（經緯度已保留備用）；清運點別名仍多為空（之後後台填，如「郵局」「二信」）；`停水停電` 關鍵字維持 rich 流程不動（`停水` 已由專屬停水查詢接手，全字匹配互不干擾）

- **停水查詢（2026-11-12 第一期，做法仿垃圾車 Flex 兩層、主題藍色系與綠色垃圾車區別；2026-11-13 測試期曾暫時放寬新北市→全台灣供真實案件測試〔苗栗案驗證列表/詳細/兩態徽章〕，已改回中正區）**
  - 資料來源：台灣自來水公司開放資料（data.gov.tw/dataset/6050）JSON `https://web.water.gov.tw/wateroffapi/openData/export/json`（⚠️ 回傳 content-type octet-stream，需 `res.text()` 再 `JSON.parse`；欄位：案件編號/區處/場所/連絡電話/案件日期時間/恢復日期時間/影響戶數/影響縣市/影響行政區/停水地區/停水原因…，注意是「場所」非「廠所」、戶數欄位叫「影響戶數」）
  - 後端 `getZhongzhengWaterOutageCases()`：篩選「影響縣市含基隆＋影響行政區含中正區」、依開始時間升冪；**模組內快取 1 小時**（`waterOutageCache`，查詢時 lazy 檢查 TTL——Vercel serverless 無常駐程序，不另做 cron；抓取失敗沿用過期快取，從未成功才回「查詢失敗」）；fetch 12 秒逾時＋User-Agent
  - 第一層「停水」→ **先過濾已結束**（`endAt < 現在`〔台北〕直接剔除，僅保留「結束 ≥ 現在」；endAt 無法解析保留保險）→ Flex 單 bubble 列表（淡藍底 `#EFF6FF`＋白卡直排、藍邊框 `#BFDBFE`、整卡可點 postback `data`＝`停水|{案件編號}`）：卡內上排＝停時～恢復時間（md 粗體 `#1E40AF` flex:1 wrap）＋「›」（**flex:0**，教訓同垃圾車），中排＝💧 徽章＋地區（xs），底排＝「點擊查看詳細停水資訊」小字（xs `#94A3B8`）；>12 案退純文字；**過濾後 0 案（實測常態）也回 Flex**：💧 xxl＋「目前沒有停水公告」lg 粗體＋「目前基隆市中正區沒有停水公告。」sm＋footer 來源小字；area 前綴去除 regex 為通用 `^[^市縣]+[市縣]\/`（非基隆專用）
  - 第二層「停水|{案件編號}」→ Flex 詳細：藍 header `#2563EB`（💧 xl flex:0＋標題 lg）；狀態徽章只有兩態（⏳即將停水 琥珀／💧停水中 玫瑰；**已結束不再有徽章**——2026-11-13 起列表已過濾已結束，`getWaterOutageBadge` 對已結束回 null，殘留舊卡點進詳細也不顯示「已恢復」）＋六列 label/value（label **flex:0** 內容寬、value flex:1 wrap）：停水時間/預計恢復/停水地區/停水原因（去方括號）/影響戶數/聯絡電話（含場所）；查無案件（案件已從 API 移除）回提示重查；**過濾只作用在列表層**（`getZhongzhengWaterOutageCases` 快取仍存全部案，詳細頁靠 caseNo 查找）
  - handleEvent：postback 分流在垃圾車之後＋關鍵字分流在垃圾車之後（兩者皆 try/catch 只 log 不互斷）；日期解析 `parseWaterDateTime`（"YYYY-MM-DD HH:MM" 台北時間→`+08:00` ISO）、格式化 `formatWaterDateTime`（"11/12(週四) 23:00"，重用 `GARBAGE_DAY_LABELS`）
  - 驗證：mock 台水 API（3 案：停水中/即將停水/已結束→應過濾，＋臺南/基隆仁愛區應過濾）結構斷言（已結束不出現、兩態徽章、點擊提示小字、舊卡點已結束案詳細無徽章、過濾後 0 案 Flex）＋快取 TTL＋LINE validate L1/L2/EMPTY＋真實 API 實測（全台測試期苗栗案驗證過列表/詳細/髒資料清理——`停水地區`/`影響戶數` 字串 "null" 歸空、戶數 "0" 顯示「—」）

### 仍可優化 / 尚未完成
- 管理端電腦版：政見管理的電腦版（已有許願、報平安與行程〔唯讀〕）；行程管理電腦版的編輯功能（新增／編輯／刪除／通知，目前須至手機盾牌管理）
- 報平安排程通知的**推播則數成本監控**（每日 20:00 催本人會消耗官方帳號推播額度，人數多時需留意；Hobby 方案 cron 2 jobs/天上限已用滿）
- 許願案件狀態變更後的 **LINE 主動通知里民**（推播進度）尚未做
- 後台管理的進階功能：批次變更狀態、匯出 CSV、依日期區間篩選
- 後台管理員身分的**動態新增/移除**（目前需改環境變數重新部署）
- 政見的新增/刪除功能（目前只能編輯既有的 8 筆）
- 行程通知現為手動觸發（notify-rsvp / notify-wish-pool），未來可視需求加行程上架/即將到來前自動提醒（需注意 LINE 官方帳號推播則數成本）

---

## 10. 新開發者（含 AI）接手流程

1. 先完整閱讀本 `HANDOVER.md`
2. 閱讀 `app.js` 與 `public/liff.html` 的現有實作
3. 向使用者確認你理解的現況
4. 等待使用者指定下一個任務後再開始修改
5. 完成一個階段後，更新本 HANDOVER.md 的「已完成」與「下一步」

**禁止**：在未理解現況前重寫專案或大幅重構。
