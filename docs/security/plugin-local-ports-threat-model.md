# 插件本機連接埠 API 威脅模型

> 適用範圍：`permissions.localPorts`、`api.ports.list()`、`api.ports.openInBrowser(id)`
> 追蹤議題：#55（Phase 2）；`terminate` 在 Phase 4，目前 manifest 會把它當成未知鍵拒絕。

## 安全目標

- 插件只能拿到整理過的 TCP 監聽資訊，拿不到命令列、完整路徑、環境變數、實際 IP、遠端位址或其他使用者的程序名稱與 pid。
- 插件讀到的清單在結構上送不出本機；不靠使用者自己把兩個權限連起來想。
- 插件不能讓瀏覽器開啟它指定的網址，只能請宿主開啟自己服務的首頁。
- 所有檢查都在 main process，插件 id 取自 sender（Worker 的 RPC 通道或面板頁的 WebContents），不取自 payload。

## 1. 資訊外洩

- **資料最小化**：`LocalPortEntry` 只有 `id, port, bind, processName, pid, ownedByCurrentUser, via, startedAt, knownService`。`bind` 只有 `loopback`／`all`／`other`；`processName` 是淨化後的執行檔名稱（去除控制字元、bidi 覆寫與零寬字元，最長 64）。其他使用者的程序一律 `processName`、`pid`、`startedAt` 為 `null`。宿主內部欄位（例如 IPv4 旗標）在對應成 `LocalPortEntry` 時排除，測試逐一比對輸出的鍵。
- **權限互斥**：manifest 解析器在 `localPorts` 與 `network`（任何形式，含 `userGranted`）或 `links` 同時出現時回 `invalid_permissions`；`plugin.schema.json` 以 `dependentSchemas` + `not` 表達同一條規則。`links.openExternal` 可以把資料塞進網址帶出，所以 `links` 也排除。
- **網路層沒有出口**：面板頁與 Plugin Host 的 session 都把 proxy 設為連不上的 `http://127.0.0.1:1`、以 `<-loopback>` 取消 loopback 例外，並設 `setWebRTCIPHandlingPolicy('disable_non_proxied_udp')`（`electron/plugin-session-egress.ts`）。WebRTC STUN/TURN 與 WebTransport 不經過 `webRequest`，所以只靠 API 清單或 `webRequest` 擋不完；真實 Electron 驗收（`scripts/e2e-port-manager.mjs`）確認 UDP 與 TCP sink 都收不到資料，也收集不到 ICE candidate。插件的 `net.fetch` 由主程序經獨立的 `plugin-network` session 發出，不受影響。
- **其他管道**：Worker 沒有 `fetch`／`WebSocket`；面板頁只能載入插件套件內的檔案；`storage` 以插件為單位隔離，`ui.postMessage` 只限同一個插件，兩個插件無法串通；`eventSource`、`badge`、`reaction`、`feed` 只流向宿主。`feed` 是純文字且不能帶外部連結。測試確認 `localPorts` 插件的 `net.fetch`、`net.requestHost` 回 `not_permitted`，`links.openExternal` 因沒有任何 host 回 `not_permitted`，`feed` 的 `link` 只接受 `grantedHosts` 內的網域，而動態核准的網域現在只在 manifest 仍宣告 `network.userGranted` 時才計入（`effectivePluginGrantedHosts`），所以先前版本核准過的網域不會變成 `localPorts` 版本的外送管道。`evil-local-ports-exfil` fixture 實際嘗試 `net.fetch`、`requestHost`、feed link 與 Worker 呼叫 `openInBrowser`，全部被拒絕；在它的 manifest 加上 `network` 或 `links` 後則無法解析。
- **跨版本外洩（儲存目錄不變量）**：互斥只檢查單一版本，但 `storage` 會跨版本保留。v1 宣告 `localPorts` 並存下清單、v2 改宣告 `network`，若兩者讀同一個目錄就能送出舊資料，而重新同意畫面只會顯示「新增網路」。解法是資料不變量，而不是檢查轉換路徑：儲存目錄是 manifest 的純函數 `pluginStorageDirectoryName(manifest)`，宣告 `localPorts` 時為 `<pluginId>/data-local-ports/`，否則為 `<pluginId>/data/`。能列出連接埠的版本只讀寫前者，能連網的版本永遠讀不到，與更新路徑、降版、`keepData` 移除或重裝無關。`PluginBroker` 的記憶體快取以目錄名稱為鍵，manifest 在執行中改變時先把舊狀態寫回自己的目錄再重新載入。`PluginRegistry` 更新時清掉舊版本資料夾的規則與移除並保留資料時，都保留兩個目錄；`keepData=false` 刪除整個插件目錄。
- **已檢查的其他持久化位置**：插件設定值與密鑰由使用者在面板輸入，插件不能寫入；`grantedHosts` 只存使用者同意過的 host 且只有 `network.userGranted` 的插件能提出，與 `localPorts` 互斥；feed、徽章與診斷只在記憶體；`log.*` 會寫入本機 app log，但插件沒有任何讀取它的 API；面板主題圖片由使用者匯入。因此沒有第二個「插件可寫、之後可讀」的持久化路徑。

## 2.5 在瀏覽器開啟遭濫用

`links` 禁止 localhost 是因為任意本機網址可對本機服務發動 CSRF。`openInBrowser` 因此限制得很緊：

- **網址由宿主組出**：插件只傳 `list()` 回傳的 `id`。任何其他字串（包含網址、path）因格式不符回 `invalid_request`，或因簽章不符回 `entry_stale`。宿主組成 `http://127.0.0.1:<port>/`；項目只有 IPv6 socket 時組成 `http://[::1]:<port>/`。只用 `http`、只開首頁。
- **可開啟條件**：`ownedByCurrentUser`、`pid` 非 `null`、`bind` 為 `loopback` 或 `all`、`knownService` 為 `null`、pid 不在 Agent Pets 自己的 pid 集合（`process.pid` ∪ `app.getAppMetrics()`；Plugin Host 是隱藏視窗而非獨立程序），且 port 不是 `electron/main/ports.ts` 實際解析出的 hook／permission／presentation port（開發版可由環境變數覆寫，所以不寫死）。否則回 `not_openable`。
- **只能由使用者觸發**：沿用 `links.openExternal` 的 trusted activation：preload 的 capture listener 觀察 `isTrusted` 的 click 或 Enter／Space，效期 1 秒、一次性，橋接層把布林值附加為第二個參數，main 只接受 `=== true`，否則 `denied`。Worker 沒有這個方法。
- **速率限制**：每插件每 60 秒 5 次（`SlidingWindowLimiter`）。
- **殘餘風險**：首頁本身也可能是會產生副作用的頁面。只開首頁、需要點擊、清單看得到程序名稱可以縮小風險，不能消除。`*` 位址無法分辨 IPv4／IPv6，視為有 IPv4；只綁 IPv6 萬用位址的程序會開啟 127.0.0.1 失敗，屬可接受的失敗方向。

## 4. 不受信任的輸出

程序名稱可由任何人命名。宿主端淨化與上限由 Phase 1 的解析器負責（stdout 上限、逾時、最多 512 筆、解析失敗只回 `port_inventory_unavailable`）。插件面板頁沿用既有 CSP；文件要求顯示名稱時使用 `textContent`，不要用 `innerHTML`。

## 5. 資源耗用

- 宿主共用一份快取（5 秒），同時只跑一個查詢，重疊的請求共用同一個 Promise。
- `list()` 每插件每 60 秒最多 `⌊60 s ÷ 快取 5 s⌋ = 12` 次；常數由匯出的快取 TTL 推導，不另外寫死。
- 超過上限回 `rate_limited`；插件停用、全域開關關閉時回 `disabled` 並清除該插件的限流狀態；移除插件時由 `PluginInstall` IPC 清除。
- 為 Phase 4 預備的 `list({ fresh: true })` 一定在呼叫之後才開始新的查詢，不回傳也不加入較早開始的查詢；在途查詢結束後，所有在它開始前到達的 fresh 呼叫共用同一次新查詢。

## 6. 不變條件

- `net.fetch` 與 `links` 仍禁止 loopback 與私有 IP；唯一的例外是 `openInBrowser`，網址完全由宿主組出，宿主不讀取頁面內容也不回傳給插件。
- `knownService` 是宿主內建、`deepFreeze` 的 registry，插件不能新增或修改。
- MCP 維持只用於呈現，不新增連接埠或程序相關工具。
- 插件仍拿不到 `x-agent-pets-token`，也不能接觸 hook server。
- 插件 id 一律取自 sender 或 runtime context。

## token（`id`）設計

`id = base64url(JSON [issuedAt, pid, port, startedAt]) + "." + base64url(HMAC-SHA256(key, JSON [pluginId, pid, port, startedAt, issuedAt]))`。

- `key` 是每次啟動由 `node:crypto` 產生的 32 位元組隨機值，只在記憶體；token 不能跨重啟，宿主也不保存逐插件的 token 表。
- `issuedAt` 是快照的 `capturedAt`。驗證流程：格式與長度（≤256）不符或不是標準編碼 → `invalid_request`；以呼叫者的插件 id 重新計算 HMAC，用 `crypto.timingSafeEqual` 比對，不符 → `entry_stale`（他人的 token、竄改、舊金鑰都落在這裡）；`now − issuedAt` 超過 30 秒或 `issuedAt` 在未來 → `entry_stale`。
- 通過後，被宣告的 `(pid, port, startedAt)` 必須仍在目前快照中（`openInBrowser` 可使用 5 秒內的快取）；pid 被重用而啟動時間不同、項目消失都回 `entry_stale`。
- 因為無狀態，Worker 輪詢不會讓面板手上的 id 失效；插件 B 的 token 對插件 A 無效。
- 殘餘風險：檢查快照到呼叫 `shell.openExternal` 之間有短暫空檔；`startedAt` 在 macOS 與 Linux 精度為 1 秒；Windows 無 PowerShell 時 `ownedByCurrentUser` 為 `false`，項目不可開啟。

## 驗證

`tests/plugin-local-ports-token.test.mts`、`tests/plugin-local-ports.test.mts`、`tests/plugin-storage-directory.test.mts`、`tests/plugin-local-ports-api.test.mts`、`tests/port-inventory.test.mts`（fresh 與 IPv4 旗標）、`tests/plugin-manifest.test.mts`、`tests/plugin-permission-units.test.mts`、`tests/plugin-panel-view.test.mts` 與公開文件測試。
