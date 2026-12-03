# N3ON Studio v2.0

Clean-room all-in-one Creator Studio (Node + React + Electron + FFmpeg + yt-dlp + Local Python AI Worker):
- **Tải video**: BiliBili public API, Dailymotion API, YouTube series/playlist, Douyin/XHS/TikTok qua `yt-dlp` (hỗ trợ cookies trình duyệt, proxy, probe format, chọn tập hàng loạt, hàng đợi 3 luồng song song).
- **Tải manga & Kho manga**: MangaDex + ComicK, tải chương không giới hạn trang, trình đọc tích hợp, theo dõi, kho local & gửi thẳng sang Dịch truyện.
- **Edit Video & Review phim**: FFmpeg filtergraph đầy đủ (scale/pad/fill/blur-bg 9:16, crop, rotate, opacity, bộ lọc màu Cinema/Vivid/Warm/Cold/B&W/Vintage/Sharpen, hiệu ứng Vignette/Flip/Blur, Che Sub `delogo` tùy chỉnh vị trí, Watermark, chèn chữ `drawtext`, burn-in `.srt`/`.ass`, trộn âm thanh `amix` Voice + BGM + gốc, lưu/tải trạng thái dự án) + pipeline Review Phim tự động.
- **TTS & Giọng Clone**: Edge Neural TTS (`edge-tts` / `msedge-tts`), CapCut Style, Google TTS, VieNeu-TTS ONNX / Windows SAPI cục bộ, OpenAI TTS, ElevenLabs (kèm Instant Voice Clone), và hồ sơ Giọng Clone dùng chung cho TTS / Review phim / Auto.
- **STT & Dịch Phụ đề**: Local `faster-whisper` (offline) + OpenAI Whisper API, dịch M2M100 local / 15+ AI Providers / Google Translate miễn phí, hàng đợi chạy nền.
- **Biên tập Phụ đề**: Timeline, tách cue, Undo/Redo, bám 100ms, tự dịch toàn bộ SRT, xuất `.ass` kèm kiểu chữ & đốt thẳng vào video qua FFmpeg.
- **Dịch truyện (Comics)**: Offline `RapidOCR` + `OpenCV Inpaint` (xóa sạch chữ gốc trong khung thoại) + Vision AI fallback + dịch hàng loạt cả chapter + kéo thả khung chữ trên Canvas.
- **Auto (DAG Workflow Engine) & AI MCP**: Nối dây trực quan giữa các node, lưu/tải quy trình, chạy thật theo thứ tự tô-pô DAG (Download → STT → Dịch → TTS → FFmpeg → Xuất bản/Webhook) + trợ lý AI MCP toàn cục (`/stats`, `/list`, `/clean`, `/tts`, `/translate`, `/download`).
- **Hệ thống**: Theo dõi CPU delta, NVIDIA GPU + VRAM thật (`nvidia-smi`), RAM, dọn cache/tệp rác, 3 theme (Dark / Midnight / Light).

### Mới trong bản này
- **Hàng đợi bền vững**: tải video, render, TTS, STT, manga, Dịch truyện, Shorts, Đăng bài và lượt chạy Auto được lưu ở `data/queues/` — tắt app rồi mở lại sẽ tự chạy tiếp (tải tiếp file dở, Auto chạy tiếp từ bước chưa xong), lỗi tải tự thử lại có back-off. Tab **Tác vụ** gom mọi hàng đợi: huỷ / thử lại / tạm dừng / xoá.
- **Edit Video**: Undo/Redo thật (Ctrl+Z / Ctrl+Y, 150 bước), mẫu xuất (preset), xuất hàng loạt, cắt đầu/cuối chính xác (`-ss` + `-t`), chữ chèn an toàn với mọi ký tự.
- **Lồng tiếng**: tách giọng/nhạc nền (Demucs hoặc FFmpeg gần đúng), nhiều giọng theo người nói, phụ đề karaoke/từng chữ (ASS).
- **Bảng thuật ngữ dùng chung** cho mọi bộ dịch (AI theo lô 40 dòng, Google, M2M100).
- **Tải video**: kèm phụ đề, chống tải trùng (download archive), cập nhật yt-dlp. **Manga**: báo chương mới, tự tải, xuất CBZ/PDF. **Dịch truyện**: dịch cả chapter chạy nền, tách ảnh webtoon dài.
- **Shorts & Tiêu đề**: tự tìm đoạn hay trong video dài → xuất 9:16 có phụ đề; gợi ý tiêu đề/mô tả/hashtag và tạo thumbnail.
- **Auto**: lịch chạy (theo phút / hằng ngày / theo thứ) và thư mục theo dõi; đăng YouTube (OAuth), Facebook Page, TikTok (cần app developer được duyệt).
- **Bảo mật & chi phí**: API key mã hoá AES-256-GCM (khoá chính bảo vệ bằng Windows DPAPI), UI chỉ thấy dạng `••••abcd`; bảng Chi phí AI theo ngày/nhà cung cấp kèm ngưỡng ngân sách.

## Chạy nhanh (Web + API)
Cần Node.js 20+ (dùng Node trong `.tools\` nếu có, không thì Node đã cài trên máy). Đặt `ffmpeg.exe`, `ffprobe.exe`, `yt-dlp.exe` vào `studio\.tools\` (hoặc khai báo đường dẫn trong Thiết lập chung).
```powershell
cd <thư mục repo>\studio
npm install
npm run dev
```
Hoặc nhấp đúp `N3ON-Studio.bat`: tự cài thư viện, build giao diện lần đầu rồi mở app.

AI cục bộ (faster-whisper, RapidOCR, Demucs, torch…) nên dùng **Python 3.11 hoặc 3.12**: nhiều gói chưa có bản cài cho Python 3.13/3.14. Chọn đường dẫn Python trong Thiết lập chung.
Mở `http://localhost:5173` (hoặc chạy production: `node server/index.js` rồi mở `http://127.0.0.1:3847`).

## Chạy bản Desktop (Electron)
```powershell
npm run dev:electron
```

## Đóng gói bộ cài Windows `.exe`
```powershell
npm run build:exe
```

## Test nhanh (< 1 phút)
1. Khởi động server: `node server/index.js`.
2. Mở `http://127.0.0.1:3847/api/health` — xác nhận `ok: true`, `version: "2.0.0"`, `ytDlp`, `ffmpeg`, `localAi`.
3. Mở `http://127.0.0.1:3847` — kiểm tra GPU RTX trên sidebar, tạo giọng Edge Neural ở tab **TTS**, duyệt BiliBili ở tab **Tải video**, và chạy 1 luồng ở tab **Auto**.
