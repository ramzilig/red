
const express = require('express'), multer = require('multer'), cors = require('cors');
const { spawn } = require('child_process'), fs = require('fs'), path = require('path'), crypto = require('crypto');

const TMP = '/tmp/zalet', OUT = path.join(TMP, 'out'), BGDIR = path.join(__dirname, 'backgrounds');
fs.mkdirSync(OUT, { recursive: true });

const app = express();
app.use(cors()); // после запуска замени на cors({ origin: 'https://твой-сайт' })
app.use('/out', express.static(OUT));
app.use(express.static(path.join(__dirname, 'public'))); // сайт отдаётся с этого же сервера
const upload = multer({ dest: path.join(TMP, 'in'), limits: { fileSize: 300 * 1024 * 1024 } });

const jobs = {};
let queue = Promise.resolve(); // по одной задаче, чтобы не упереться в память

const run = (cmd, args) => new Promise((res, rej) => {
  const p = spawn(cmd, args); let o = '', e = '';
  p.stdout.on('data', d => o += d); p.stderr.on('data', d => e += d);
  p.on('close', c => c ? rej(new Error(e.slice(-300))) : res(o));
});

async function processJob(job, file, opt) {
  try {
    job.status = 'working'; job.pct = 3;
    const dur = parseFloat(await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]));
    if (!dur) throw new Error('Не удалось прочитать видео');
    const starts = [];
    for (let s = 0; s + 5 <= dur && starts.length < 3; s += opt.len) starts.push(s);
    if (!starts.length) starts.push(0);
    const Ht = Math.round(1280 * (100 - opt.bgPct) / 100 / 2) * 2, Hb = 1280 - Ht;
    const bgList = fs.existsSync(BGDIR) ? fs.readdirSync(BGDIR).filter(f => f.endsWith('.mp4')) : [];
    // нужный фон по имени, а если такого файла нет — любой из имеющихся
    const bgFile = bgList.find(f => f === opt.bg + '.mp4') || bgList[Math.floor(Math.random() * bgList.length)];
    for (let i = 0; i < starts.length; i++) {
      const name = `${job.id}_${i + 1}.mp4`;
      const bgIn = bgFile
        ? ['-stream_loop', '-1', '-i', path.join(BGDIR, bgFile)]
        : ['-f', 'lavfi', '-i', `gradients=s=720x${Hb}:speed=0.03:d=${opt.len}`];
      await run('ffmpeg', ['-y', '-ss', String(starts[i]), '-t', String(opt.len), '-i', file, ...bgIn,
        '-filter_complex',
        `[0:v]scale=720:${Ht}:force_original_aspect_ratio=increase,crop=720:${Ht},setsar=1[t];` +
        `[1:v]scale=720:${Hb}:force_original_aspect_ratio=increase,crop=720:${Hb},setsar=1[b];[t][b]vstack[v]`,
        '-map', '[v]', '-map', '0:a?', '-t', String(opt.len), '-r', '30',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-c:a', 'aac', '-shortest', path.join(OUT, name)]);
      job.clips.push('/out/' + name);
      job.pct = Math.round((i + 1) / starts.length * 100);
    }
    job.status = 'done';
  } catch (e) { job.status = 'error'; job.error = e.message; }
  fs.unlink(file, () => {});
}

app.post('/api/jobs', upload.single('video'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Загрузи видео' });
  const clamp = (v, a, b, d) => Math.min(b, Math.max(a, parseInt(v) || d));
  const opt = { len: clamp(req.body.len, 15, 60, 45), bgPct: clamp(req.body.bgPct, 20, 70, 50), bg: String(req.body.bg || '') };
  const id = crypto.randomBytes(6).toString('hex');
  const job = jobs[id] = { id, status: 'queued', pct: 0, clips: [], created: Date.now() };
  queue = queue.then(() => processJob(job, req.file.path, opt));
  res.json({ id });
});

app.get('/api/jobs/:id', (req, res) => {
  const j = jobs[req.params.id];
  j ? res.json(j) : res.status(404).json({ error: 'Задача не найдена' });
});


setInterval(() => { // чистим файлы и задачи старше часа
  const old = Date.now() - 3600e3;
  for (const f of fs.readdirSync(OUT)) { const p = path.join(OUT, f); if (fs.statSync(p).mtimeMs < old) fs.unlink(p, () => {}); }
  for (const k in jobs) if (jobs[k].created < old) delete jobs[k];
}, 600e3);

app.listen(process.env.PORT || 3000, () => console.log('listening'));
