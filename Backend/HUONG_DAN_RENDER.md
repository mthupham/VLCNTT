# Triển khai Node-RED lên Render.com + OneSignal (giấu API key)

## 1. Cấu trúc repo (GitHub/GitLab)
```
flows.json      <- đã gỡ sạch key (không còn khóa nào trong file)
package.json    <- node-red + @flowfuse/node-red-dashboard
settings.js     <- cổng PORT, editor ở /admin, có mật khẩu
render.yaml     <- (tuỳ chọn) khai báo dịch vụ
.gitignore
```
`@flowfuse/node-red-dashboard` bắt buộc phải có vì flows gốc chứa node `ui-base`/`ui-theme`; thiếu thì Node-RED báo "missing node types" và dừng toàn bộ flow.

## 2. Tạo dịch vụ trên Render
New → **Web Service** → chọn repo.
- Root Directory: `Backend`
- Runtime: Node · Build: `npm install` · Start: `npm start`
- Health check path: `/api/config`

Frontend được deploy riêng trên Vercel: đặt **Root Directory** là `Frontend` và deploy trang tĩnh (không cần build command). Frontend hiện gọi API tại `https://aerosense-backend-ew5e.onrender.com` trong `Frontend/script/api.js`; nếu URL backend thay đổi, cập nhật URL này và đặt `CORS_ORIGINS` trên Render thành origin frontend chính xác.

### Environment (Render → Environment). Đây là nơi duy nhất chứa bí mật
| Biến | Giá trị |
|---|---|
| `ONESIGNAL_APP_ID` | App ID trong OneSignal |
| `ONESIGNAL_API_KEY` | REST API Key trong OneSignal (**khóa mới**, xem mục 5) |
| `SUPABASE_URL` | `https://<project>.supabase.co` |
| `SUPABASE_ANON_KEY` | publishable key của Supabase |
| `DEVICE_ID` | trùng Device ID của ESP32 (mặc định `aerosense012414`) |
| `ADMIN_PASSWORD_HASH` | hash bcrypt của mật khẩu editor (cách tạo bên dưới) |
| `NODE_VERSION` | `20` |

Tạo hash mật khẩu (chạy trên máy bạn):
```
npx node-red-admin hash-pw
```
Nhập mật khẩu, copy chuỗi `$2b$08$...` dán vào `ADMIN_PASSWORD_HASH`. Editor sẽ ở `https://<tên>.onrender.com/admin` (user `admin`). **Không đặt biến này thì editor bị tắt hẳn**, backend vẫn chạy.

## 3. Cài OneSignal cho frontend trên Vercel
1. OneSignal → app của bạn → **Settings → Push & In-App → Web**.
2. **Site URL** = origin frontend, hiện là `https://aerosense-frontend.vercel.app` (đúng domain, có `https://`, không có dấu `/` cuối).
3. **Tắt** Local Testing (Vercel đã có HTTPS thật), bật Auto Resubscribe.
4. Giữ đường dẫn service worker mặc định (`OneSignalSDKWorker.js`). File `Frontend/OneSignalSDKWorker.js` được deploy cùng frontend và phải mở được tại `https://aerosense-frontend.vercel.app/OneSignalSDKWorker.js`. Service worker phải cùng origin với trang web; endpoint worker trên Render không dùng được cho frontend Vercel.
5. Mở `https://aerosense-frontend.vercel.app/` trên điện thoại → đăng nhập → **Enable push** → cho phép → **Test Mobile Push**. Không mở `/home` trên Render: Render chỉ phục vụ API, không host giao diện frontend.

iPhone: iOS 16.4+ và phải *Add to Home Screen* trước. Android Chrome nhận trực tiếp.

## 4. Những gì đã được giấu / bảo vệ
- **OneSignal REST API Key**: chỉ nằm trong Environment của Render, chỉ backend dùng; trình duyệt không bao giờ thấy. (App ID là thông tin công khai theo thiết kế của OneSignal, trình duyệt cần nó để đăng ký.)
- **Supabase URL/anon key**: đã bỏ khỏi `flows.json`, kể cả trong flow đăng nhập/đăng ký.
- **Editor Node-RED**: ở `/admin`, bắt buộc mật khẩu; không có hash thì tắt.
- `/api/state`, `/api/ir/cmd`, `/api/push/test`, `/api/history`: đều yêu cầu đăng nhập (JWT Supabase). Token đã xác thực được nhớ 60 giây để không gọi Supabase mỗi 3 giây.
- `/api/config` không còn trả `deviceId` (tránh lộ tiền tố topic MQTT).

Còn lại là thông tin công khai theo thiết kế: Supabase publishable key đi kèm RLS. Chính sách RLS mới là lớp bảo vệ, đừng tắt.

## 5. Quan trọng: đổi khóa đã lộ
REST API Key OneSignal đã xuất hiện trong file bạn gửi ở cuộc trò chuyện này. Hãy vào OneSignal → **Settings → Keys & IDs**, tạo key mới, xóa key cũ, rồi dán key mới vào Render. Đừng commit key vào repo.

## 6. Lưu ý riêng của Render
- **Gói Free tự ngủ sau ~15 phút không có truy cập HTTP.** Khi ngủ, Node-RED không nhận MQTT, không lưu Supabase, không gửi push. Cách xử lý: nâng lên gói trả phí, hoặc dùng UptimeRobot ping `https://<tên>.onrender.com/api/config` mỗi 5 phút (gói free có đủ giờ chạy liên tục cho 1 dịch vụ). Lần đánh thức đầu mất khoảng nửa phút.
- Ổ đĩa Render là **tạm thời**: sửa flow trực tiếp trong editor sẽ mất khi deploy lại. Hãy sửa `flows.json` trong repo rồi push.
- Bộ nhớ ngữ cảnh (cache cảm biến, token) mất khi khởi động lại, tự phục hồi sau vài giây khi ESP32 gửi dữ liệu mới.
- Mỗi lần ESP32 đổi cấu hình, `Device ID` trong sketch phải trùng biến `DEVICE_ID`.
- Broker `broker.hivemq.com` là công cộng: ai biết topic đều gửi được lệnh IR. Giữ `DEVICE_ID` khó đoán, hoặc dùng broker riêng có mật khẩu (HiveMQ Cloud miễn phí hỗ trợ TLS + user/password).
