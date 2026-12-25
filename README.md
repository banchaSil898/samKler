กูว่าเรามาถึงจุดที่ควรเริ่มทำจริงแล้วว่ะ 555 แต่กูอยากให้เริ่มจาก **PoC (Proof of Concept) ที่พิสูจน์ว่าเราสามคนคุยกันได้จริง** ก่อน แล้วค่อยขยายเป็นระบบเต็มตัว

เพราะถ้าส่วนที่สำคัญที่สุดทำไม่ได้ เราจะได้ไม่เสียเวลาไปกับ Infrastructure

## 1. สร้างโปรเจกต์ใหม่แยก repo

กูขอใช้ชื่อชั่วคราวว่า `ai-office`

```text
C:\work\
├── teleprompter/
└── ai-office/                ← โปรเจกต์ใหม่
```

ให้เป็นเครื่องมือส่วนตัวที่ใช้กับโปรเจกต์ไหนก็ได้ในอนาคต

## 2. Development Roadmap

### Phase 0 — Proof of Concept

**เป้าหมายคือเราสามคนคุยกันใน Telegram ได้**

```text
       📱 Telegram Group
              ↕
       Node.js (Local)
          ↙       ↘
     Codex CLI   Claude CLI
```

เริ่มจาก Windows เครื่องเดียวก่อน ยังไม่ต้องใช้ Firebase หรือ Cloudflare

- [ ] สร้าง Telegram Bot สองตัว
- [ ] สร้าง Telegram Group
- [ ] เขียน Node.js รับส่งข้อความ
- [ ] ทดลองเรียก Codex CLI
- [ ] ทดลองเรียก Claude CLI
- [ ] ตรวจสอบว่าใช้ subscription เดิมได้ตามเงื่อนไข
- [ ] ทดลอง resume session
- [ ] ทดลองส่งบริบทการสนทนาร่วมกัน
- [ ] วัด usage จริง

**เกณฑ์ผ่าน**

มึงสามารถเปิดมือถือแล้วคุยแบบนี้ได้จริง

> 👨‍💻 Tor — พวกมึงคิดว่าโปรเจกต์นี้ควรใช้ Firebase หรือ Supabase?
>
> 🟠 Claude — กูเสนอ Firebase เพราะ...
>
> 🤖 Codex — กูเห็นด้วยกับ Claude บางส่วน แต่มีข้อควรระวัง...
>
> 👨‍💻 Tor — Claude มึงว่าไงกับที่ Codex ทัก?
>
> 🟠 Claude — ประเด็นที่ Codex ทักเรื่อง...

ถ้าทำได้และค่าใช้จ่ายอยู่ในขอบเขตที่มึงรับได้ เราค่อยไปต่อ

### Phase 1 — Cloud Orchestrator

ย้ายระบบส่วนกลางขึ้น Cloud

- [ ] Cloudflare Workers + Hono
- [ ] Telegram Webhook
- [ ] Firebase Realtime Database
- [ ] Shared Chat History
- [ ] Job Queue
- [ ] Authentication และ Security Rules
- [ ] ป้องกันงานซ้ำและ AI คุยวน

### Phase 2 — Multi-machine

- [ ] Windows Worker
- [ ] macOS Worker
- [ ] Online / Offline Presence
- [ ] สลับเครื่องผ่าน Telegram
- [ ] Project Folder Mapping
- [ ] Context Handoff
- [ ] ตรวจสอบสถานะ Git ก่อนสลับเครื่อง

### Phase 3 — AI Collaboration

- [ ] Telegram Topics แยก Project
- [ ] Direct / Group / Debate Mode
- [ ] Working Agreement
- [ ] Permission และ Approval
- [ ] Usage Monitoring
- [ ] สั่งงานเขียนโค้ดและ QA ผ่าน Telegram

### Phase 4 — ของเล่น 555

- [ ] Pixel Office
- [ ] Live Agent Status
- [ ] Dashboard
- [ ] ตัวละครเดินไปเดินมา

---

## 3. Technology Stack ที่กูเสนอ

| Component | Technology |
|---|---|
| Language | TypeScript |
| Runtime | Node.js |
| Package Manager | pnpm |
| Monorepo | pnpm workspace |
| Telegram | grammY |
| Cloud API | Hono |
| Cloud Runtime | Cloudflare Workers |
| Database | Firebase Realtime Database |
| Validation | Zod |
| Testing | Vitest |
| AI Integration | Native CLI |

ทั้งหมดนี้ยังเป็นข้อเสนอ ยังไม่ได้ลง package หรือสร้างไฟล์อะไร

## 4. มีเรื่องสำคัญที่กูเพิ่งไปเช็กเพิ่ม

เรื่องการใช้ Claude ผ่าน subscription เดิม

เอกสาร Anthropic ระบุว่าผู้ใช้สามารถล็อกอินด้วย subscription ของตัวเองผ่าน Claude Code binary ต้นฉบับได้ แต่มีข้อจำกัดเรื่องการนำ OAuth credential ไปใช้กับแอปภายนอก

ดังนั้นเราจะทดลองผ่าน CLI ต้นฉบับโดยตรง ไม่ดึง OAuth token ออกมาใช้เอง และตรวจสอบรูปแบบการใช้งานอัตโนมัติให้ชัดเจนก่อน

- [Anthropic — Legal and Compliance](https://code.claude.com/docs/en/legal-and-compliance)
- [Claude Code — Headless Mode](https://code.claude.com/docs/en/headless)

กูยังไม่รับประกันเรื่องค่าใช้จ่ายเพิ่มเติม 0 บาทจนกว่าเราจะพิสูจน์ Phase 0 ผ่าน

---

## 5. ส่วนที่มึงต้องเตรียมเองตอนนี้

มีแค่ Telegram อย่างเดียว

1. เข้า [@BotFather](https://t.me/BotFather)
2. พิมพ์ `/newbot`
3. สร้าง Bot สำหรับ Codex
4. สร้าง Bot สำหรับ Claude
5. สร้าง Private Group แล้วเชิญทั้งสองตัวเข้าไป

เก็บ Bot Token ไว้ก่อน **ไม่ต้องส่งมาในแชตนี้** เดี๋ยวเราทำไฟล์ config ให้มึงใส่เอง

Firebase กับ Cloudflare ยังไม่ต้องทำอะไร

---

## 6. แล้วกูอยากเสนออีกอย่าง

ไหน ๆ เรากำลังจะสร้างระบบให้ Codex กับ Claude ทำงานร่วมกันแล้ว

**ทำไมเราไม่ให้ Codex กับ Claude ช่วยกันออกแบบระบบที่ตัวเองกำลังจะเข้าไปอยู่เลยวะ 555**

กูอยากเริ่มจากขั้นตอนนี้

1. กูกับมึงตกลง requirement เบื้องต้น
2. กูเรียก Claude มาปรึกษา Architecture และ feasibility
3. ให้ Claude ช่วย challenge แนวคิดที่เราคุยกันมา โดยเฉพาะเรื่อง CLI, session, subscription และ security
4. เอาข้อสรุปมาคุยกับมึง
5. สร้าง repo พร้อมเอกสารออกแบบ
6. เริ่มเขียน Phase 0

แต่ก่อนอื่นมาตั้งชื่อโปรเจกต์กันหน่อย

| ชื่อ | Concept |
|---|---|
| **AI Office** | ตรงตัว เข้าใจง่าย |
| **AI Roundtable** | โต๊ะประชุมของเหล่า AI |
| **Dev Den** | รังของเหล่านักพัฒนา |
| **Council** | สภาที่ปรึกษาส่วนตัว |
| **Tor's Office** | บริษัทมึงเอง 555 |
| **สามเกลอ (SamKler)** | มึง กู Claude |

กูแอบชอบ **SamKler** ว่ะ มีความเป็นโปรเจกต์ส่วนตัวดี แล้วอนาคตถ้ามี AI ตัวอื่นเพิ่มก็ค่อยรับพนักงานใหม่ 555

มึงอยากตั้งชื่อว่าอะไร แล้วให้กูไปเรียก Claude มาประชุมเรื่องนี้ก่อนเลยไหม?
