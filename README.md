# Universal Quiz CD Reader (v5.22)

**Created by / Tác giả:** Hoàng and Thạch Anh

> 🇻🇳 [Hướng dẫn sử dụng (Tiếng Việt)](#hướng-dẫn-sử-dụng-tiếng-việt) · 🇬🇧 [User's Guide (English)](#users-guide-english)

A lightweight, offline-first medical & MCQ study Progressive Web App (PWA) supporting clinical case vignettes, spaced repetition (SRS), mock exams, rich editing, Word (`.docx`) export, and multi-device Supabase cloud sync.

---

## Hướng dẫn sử dụng (Tiếng Việt)

### 1. Chọn hồ sơ & Đồng bộ đa thiết bị
- **Trang chọn người dùng (Trang 0):** Khi mở ứng dụng lần đầu, chọn hồ sơ của bạn hoặc bấm **Tạo hồ sơ mới** (có thể đặt thêm mã PIN 4 số tùy chọn để tránh bấm nhầm sang hồ sơ người khác).
- **Chuyển hồ sơ:** Nhấn vào nút **`👤 [Tên]`** trên thanh công cụ ở bất kỳ trang nào để đổi người dùng.
- **Đồng bộ đám mây (`🔄 Đồng bộ`):**
  - Có mặt ở cả **Trang chủ**, **Trang chủ đề**, và **Trang học**; ứng dụng cũng tự động đồng bộ nền khi mở bộ đề hoặc sau khi bạn làm bài/chỉnh sửa.
  - **Dữ liệu riêng từng người dùng:** Tiến độ làm bài, phương án đã loại trừ, nhãn `Quên / Khó / Nhớ`, lịch sử SRS, nhiệt độ học theo ngày và **highlight cá nhân** được đồng bộ riêng theo từng hồ sơ.
  - **Nội dung dùng chung:** Khi bạn sửa đề, sửa phương án, sửa đáp án đúng, thêm giải thích hoặc dán ảnh minh họa, thay đổi sẽ được cập nhật trực tiếp và đồng bộ cho mọi người dùng cùng học bộ đề đó.

### 2. Quản lý & Tải bộ đề (Trang chủ)
- **Kho bộ đề Online (`☁️ Kho bộ đề Online (Vercel)`):** Nhấn để tải trực tiếp các bộ đề đã xuất bản về máy (hoặc bấm nút **↻** để kiểm tra bộ đề mới).
- **Nhập bộ đề từ máy (`+ Nhập file`):** Hỗ trợ nhập file `.html` (chuẩn `#app-data` hoặc HTML cũ) và `.txt`. Khi nhập HTML có thẻ tag, bạn có thể chọn **thẻ phân loại Chủ đề / Bộ đề con** để tổ chức cây thư mục rõ ràng.
- **Cây Bộ đề mẹ / Bộ đề con:** Nhấn mũi tên **`▸ / ▾`** bên trái bộ đề mẹ để mở hoặc thu gọn các chủ đề con, hoặc dùng nút **Mở tất cả / Thu gọn tất cả**.
- **Gộp / Tối ưu & Xuất Word (`.docx`):** Mở menu **Gộp / Tối ưu** để gộp nhiều bộ đề, loại bỏ câu trùng lặp, hoặc **xuất sang file Word (`.docx`)** gồm đề bài (bản mới nhất đã sửa), đáp án đúng, giải thích, tên chủ đề ở đầu câu và thẻ gốc ở cuối câu (không kèm ảnh hay timestamp).
- **Sao lưu ngoại tuyến (Offline):** Luôn giữ tùy chọn **Xuất Full HTML**, **Full Backup**, và **Gộp tiến độ JSON** để lưu trữ hoặc dùng hoàn toàn không cần mạng.

### 3. Học tập trên Trang Học
- **Làm bài & Ca lâm sàng:**
  - Hỗ trợ câu hỏi 1 đáp án, nhiều đáp án, Đúng/Sai và **Ca lâm sàng dạng đề giấy** (tình huống hiển thị 1 lần ở trên cùng, các câu hỏi con xếp gọn phía dưới).
- **Thanh công cụ trên mỗi thẻ câu hỏi:**
  - **`↺ Làm lại`**: Xóa lựa chọn và xóa luôn các phương án đã gạch loại trừ của câu đó.
  - **`🔀`**: Bật/tắt trộn đáp án riêng cho từng câu (hữu ích với các câu kiểu *"Cả A và B đều đúng"*).
  - **`🖍️`**: Bôi màu ghi nhớ (lưu riêng theo từng người dùng).
  - **`🖼️`**: Chèn hoặc dán hình ảnh trực tiếp vào câu hỏi / giải thích / ca lâm sàng.
  - **`Edit`**: Chỉnh sửa trực tiếp nội dung câu hỏi, phương án, giải thích; khi đã hiện đáp án có thể tick đổi lại đáp án đúng.
  - **`<s>ABCD</s>`**: Bật chế độ gạch loại trừ phương án nhiễu.
  - **`EN/VI`**: Chuyển đổi ngôn ngữ hiển thị (nếu bộ đề có song ngữ).
  - **`AI`**: Sao chép nhanh câu hỏi (kèm ca lâm sàng nếu có) theo mẫu prompt tối ưu sẵn cho **NotebookLM**.
- **Đánh giá mức độ nhớ (cuối thẻ):** Chọn giữa **`Quên`** (mặc định), **`Khó`**, và **`Nhớ`** để phục vụ ôn tập SRS.
- **Lọc, Trộn & Điều hướng nhanh:**
  - Lọc câu theo **`Trạng thái`** (Chưa làm, Đúng, Sai, Quên/Khó/Nhớ…) và **`Theo chủ đề`** (lọc theo bộ đề con hoặc thẻ tag).
  - **Trộn đáp án:** Chỉ áp dụng cho các câu **chưa làm** (tự động tôn trọng các câu đã tắt `🔀`).
  - **Menu `Công cụ ▾`:**
    - **`Đến câu đang làm`**: Nhảy đến câu vừa làm gần nhất theo thời gian (hoặc câu chưa làm đầu tiên nếu chưa có lịch sử).
    - **`Đến câu đã làm xa nhất`**: Nhảy đến vị trí xa nhất bạn đã học, rất tiện sau khi gộp tiến độ hoặc lỡ bấm nhầm câu ở đầu bộ đề.

### 4. Ôn tập SRS & Thi thử (Mock Exam)
- **Chế độ SRS:** Gom các câu cần ôn theo thuật toán lặp lại ngắt quãng. Khi vào phiên SRS, trạng thái hiển thị của các câu tạm thời được đặt về **Chưa làm** và xóa gạch loại trừ để bạn tự kiểm tra lại từ đầu mà không làm mất lịch sử gốc.
- **Chế độ Thi thử:**
  - Cho phép chọn số lượng câu, chủ đề và thời gian làm bài.
  - Mỗi **Ca lâm sàng** được tính là **1 câu lớn (1.0 điểm)** và luôn đi trọn bộ các câu con; mỗi câu con trong ca $k$ câu được tính điểm phân số ($1/k$ điểm).
  - Sau khi nộp bài, xem điểm chi tiết và danh sách chủ đề yếu nhất để ôn bổ sung.

### 5. Đăng thêm bộ đề mới lên Vercel (Dành cho quản trị viên)
1. Copy file `.html` bộ đề mới vào thư mục `decks/`.
2. Chạy PowerShell trong thư mục gốc của ứng dụng:
   ```powershell
   .\update-catalog.ps1
   ```
3. Đẩy lên GitHub (`git add decks/ && git commit -m "Add deck" && git push`). Vercel sẽ tự động triển khai trong ~20 giây và bộ đề mới sẽ xuất hiện trong **`☁️ Kho bộ đề Online (Vercel)`** trên mọi thiết bị.

---

## User's Guide (English)

### 1. User Profiles & Multi-Device Sync
- **User Picker (Page 0):** On first launch, choose your profile card or click **Create Profile** (with an optional 4-digit PIN to prevent accidental profile switching).
- **Switch Profile:** Click **`👤 [Name]`** in the top bar on any page to switch users.
- **Cloud Sync (`🔄 Đồng bộ`):**
  - Available on **Home (Page 1)**, **Sections (Page 2)**, and **Study (Page 3)**, plus automatic background sync when opening a deck or after making edits.
  - **Per-User Data:** Answers, eliminated choices, `Quên / Khó / Nhớ` memory ratings, SRS scheduling, daily study heatmap, and **personal highlights** sync privately per user as lightweight JSON.
  - **Shared Deck Content:** Edits to question stems, options, answer keys, explanations, clinical vignettes, and pasted images sync directly across all users studying the same deck.

### 2. Managing & Importing Decks (Home Page)
- **Online Cloud Library (`☁️ Kho bộ đề Online (Vercel)`):** Download or update published decks in one click (tap **↻** to refresh the catalog).
- **Local Import (`+ Nhập file`):** Import `.html` (`#app-data` or legacy HTML) and `.txt` decks. When importing tagged HTML decks, you can choose which tag defines **Topics / Sub-decks** to organize them into a collapsible hierarchy.
- **Mother / Sub-Deck Tree:** Click the **`▸ / ▾`** arrow on the left of a deck to expand or collapse its sub-topics, or use **Expand All / Collapse All**.
- **Merge / Optimize & Export to Word (`.docx`):** Open **Gộp / Tối ưu** to combine decks, deduplicate questions, or export a clean **Word (`.docx`)** file containing the latest edited questions, options, correct answers, explanations, topic headers, and original footer tags (without images or timestamps).
- **Full Offline Support:** Export Full HTML, Full Backup, and JSON progress files anytime for 100% offline use.

### 3. Studying (Study Page)
- **Question Formats:** Supports single-choice MCQs, multi-select MCQs, True/False, and **paper-test Clinical Case Groups** (the vignette is shown once at the top with all sub-questions stacked cleanly underneath).
- **Per-Card Action Bar:**
  - **`↺ Làm lại`**: Reset the question's selected answer and clear any eliminated choices.
  - **`🔀`**: Toggle choice shuffling for that individual question only (useful for *"Both A and B"* questions).
  - **`🖍️`**: Highlight key text (saved per user).
  - **`🖼️`**: Insert or paste images into questions, explanations, or clinical vignettes.
  - **`Edit`**: Edit question text, options, explanations, and correct answer keys inline.
  - **`<s>ABCD</s>`**: Strikethrough / eliminate wrong options while thinking.
  - **`EN/VI`**: Toggle between English and Vietnamese (for bilingual decks).
  - **`AI`**: Copy a structured prompt (including the parent clinical vignette if applicable) tailored for **NotebookLM**.
- **Memory Rating (Card Footer):** Rate each card **`Quên`** (Forgot, default), **`Khó`** (Hard), or **`Nhớ`** (Remembered) for SRS review.
- **Filtering, Shuffling & Quick Jump:**
  - Filter by **`Trạng thái`** (Status) and **`Theo chủ đề`** (Topic / Sub-deck / Tag).
  - **Shuffle Choices:** Applies only to **unanswered** questions and respects per-card `🔀` locks.
  - **`Công cụ ▾` (Tools Menu):**
    - **`Đến câu đang làm`** (*Jump to current*): Jumps to the most recently answered card (falling back to the first unanswered card).
    - **`Đến câu đã làm xa nhất`** (*Jump to furthest*): Jumps to the furthest position reached in the deck—helpful after merging progress or accidentally clicking an earlier card.

### 4. Spaced Repetition (SRS) & Mock Exam Mode
- **SRS Mode:** Collects due cards for spaced-repetition review. Entering SRS temporarily resets cards to an unanswered state with eliminations cleared for a clean review session without erasing original study history.
- **Mock Exam Mode:**
  - Configure question count, topic filter, and timer.
  - Each **Clinical Case** counts as **1 exam unit (1.0 pt)** with all sub-questions kept together; each sub-question in a case of $k$ questions is scored fractionally ($1/k$ pt).
  - Submitting displays your fractional score breakdown and weakest topics.

### 5. Publishing New Decks to Vercel (Admin Workflow)
1. Copy new `.html` deck file(s) into `decks/`.
2. Run the catalog script in PowerShell from the app root:
   ```powershell
   .\update-catalog.ps1
   ```
3. Commit and push to GitHub (`git add decks/ && git commit -m "Add deck" && git push`). Vercel automatically redeploys in ~20 seconds, and every device immediately sees the new deck under **`☁️ Kho bộ đề Online (Vercel)`**.
