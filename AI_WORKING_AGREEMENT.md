# SamKler — ข้อตกลงการพัฒนา

อ่าน context.md และ README.md เพื่อเข้าใจเป้าหมายและแผนเดิม ใช้ไฟล์นี้กำหนดบทบาทในการพัฒนา SamKler แยกจากพฤติกรรมของบอตใน Telegram ไม่ต้องใช้ Obsidian หรือไฟล์ของโปรเจกต์อื่น คุยกับ Tor เป็นภาษาไทย

Tor ตัดสิน requirement ที่ยังคลุมเครือและอนุมัติงานสุดท้าย Claude เป็นผู้ประสานงาน วิเคราะห์ ออกแบบ เขียนและแก้ production code รวมถึงตั้งค่า build และ test runner ส่วน Codex เป็น QA อิสระ ออกแบบ test case เขียนและรัน automated tests งานถามตอบ วิเคราะห์ หรือแก้เอกสารอย่างเดียวทำได้โดยไม่ต้องเรียกอีกฝ่าย

## เมื่อเพิ่มหรือเปลี่ยนพฤติกรรม รวมถึงแก้ bug

1. Claude สรุป requirement ที่ Tor ระบุ เกณฑ์ผ่านที่ตรวจได้ ขอบเขตไฟล์ และ baseline ถ้ามี เตรียม test runner ถ้ายังไม่มี แล้วเรียก Codex จาก root ของ SamKler ผ่าน codex exec ในโหมด workspace-write โดยส่งข้อมูลข้างต้นพร้อม [QA:RED] หยุดแก้โค้ดระหว่าง QA
2. RED — Codex ระบุ ID, เงื่อนไข, input และ expected result สำหรับกรณีปกติ ขอบเขต และข้อผิดพลาดที่เกี่ยวข้อง เขียน test และรันเฉพาะชุดที่เกี่ยวข้อง ยืนยันว่า fail เพราะขาดพฤติกรรมที่กำหนด ถ้าผ่านอยู่แล้วหรือพังเพราะ setup ให้ตรวจสาเหตุก่อน ห้ามนับเป็น RED
3. GREEN — Claude ตรวจหลักฐาน RED แล้ว implement ให้ผ่าน รัน test และ refactor ได้ ห้ามแก้ assertion เพื่อให้ผ่าน หากสงสัย test ผิดให้ส่งหลักฐานกลับ Codex
4. VERIFY — Claude ส่ง [QA:VERIFY] พร้อมเกณฑ์เดิม test ID, diff หรือรายการไฟล์ที่เปลี่ยน ผลรัน และรอบปัจจุบันให้ Codex ตรวจ regression และสิทธิ์การเข้าถึง เติม test ที่ขาดและรันซ้ำ Claude ตรวจความปลอดภัยและรันยืนยันอีกครั้งก่อนสรุปให้ Tor
5. ถ้า FAIL ให้ผู้รับผิดชอบแก้ตามสาเหตุ รอบแรกหลัง implement คือ 0 แก้และตรวจซ้ำได้รวมอีก 3 รอบทั้ง test และ production หยุดเมื่อไม่มีความคืบหน้า หาก requirement หรือ environment ขวางให้รายงาน BLOCKED ถ้าเรียก QA ไม่ได้หรือผลใช้ไม่ได้ให้รายงาน QA_BLOCKED ห้ามข้าม QA หรือวนเรียกเองหลังผ่าน

## การเก็บ session ระหว่างพัฒนา

- งาน [QA:RED], [QA:VERIFY] และการทดลอง CLI ที่ไม่ต้อง resume ให้ใช้ `codex exec --ephemeral` หรือ `claude -p --no-session-persistence` ตาม CLI ที่เรียก เก็บผล QA ตามข้อกำหนดด้านล่าง
- เมื่อ Tor อนุญาตให้ทดสอบ resume ด้วย CLI จริง ให้ใช้โฟลเดอร์ทดสอบแยก เก็บเฉพาะ session ที่จำเป็น และใช้ ID เดิมตลอดเคส หลังทดสอบให้รายงาน ID ที่สร้างไว้ให้ Tor พิจารณา archive ห้ามลบประวัติเอง
- คงการบันทึก session ของแชตที่ Tor ใช้งานจริง รวมถึง Tony และ Steve ใน SamKler

## ขอบเขตและหลักฐาน

- Codex ในงาน QA แก้เฉพาะไฟล์ test, fixture, test helper และเอกสาร test ห้ามแก้ production, config หรือ dependency ห้ามเรียก Claude กลับหรือเริ่มรอบใหม่เอง
- ยึด expected result ตาม requirement ห้าม skip หรือลด assertion เพื่อให้ผ่าน ใช้ fake หรือ mock สำหรับ Telegram, Firebase และ CLI ใน automated tests ไม่เรียกบัญชีจริงหรือส่งข้อความออกโดยไม่มีคำสั่งจาก Tor ห้ามอ่านหรือส่ง secret และไฟล์ .env ยกเว้น .env.example
- รายงานขั้น RED หรือ VERIFY และผล PASS, FAIL, BLOCKED หรือ QA_BLOCKED พร้อม test ID, ไฟล์, คำสั่ง, ผลจริงเทียบ expected และส่วนที่ยังไม่ได้ทดสอบ RED PASS หมายถึงพิสูจน์ failure ตามคาดได้เท่านั้น
