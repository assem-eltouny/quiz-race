# Quiz Race — سباق الأسئلة

ارفع محاضرة PDF → التطبيق يولّد أسئلة MCQ على التعريفات والمواضيع → أنشئ غرفة بكود/لينك → تلعب مع زميلك لايف في نفس اللحظة.

- **Real-time:** SSE (Server-Sent Events) — التحديث بيوصل للاتنين فورًا بدون refresh.
- **بدون حساب:** اسمك فقط.
- **البنوك:** كل PDF = بنك أسئلة، محفوظ في المتصفح، وتقدر تعمل منه غرف متعددة.
- **السيرفر:** Node بدون dependencies، الغرف في الذاكرة.

## تشغيل محلي
```bash
GEMINI_API_KEY=your_key node server.js
```
## نشر Render
Start: `node server.js` — Env: `GEMINI_API_KEY`
