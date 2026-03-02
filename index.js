require('dotenv').config();
const { Telegraf, Scenes, session } = require('telegraf');
const { PrismaClient } = require('@prisma/client');
const express = require('express');
const nodemailer = require('nodemailer');
const crypto = require('crypto');
const fetch = require('node-fetch');

const prisma = new PrismaClient();
const bot = new Telegraf(process.env.BOT_TOKEN);
const app = express();

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));
app.set('trust proxy', true);

const ADMIN_ID = process.env.ADMIN_ID; 
let isMaintenance = false;
const transporter = nodemailer.createTransport({ service: 'gmail', auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS } });

app.use((req, res, next) => {
  if (req.path.startsWith('/api/admin') || req.path === '/admin') return next();
  if (isMaintenance) { if (req.path.startsWith('/api/')) return res.status(503).json({ success: false }); return res.status(503).sendFile(__dirname + '/maintenance.html'); }
  next();
});

const generateRefCode = () => Math.random().toString(36).substring(2, 8).toUpperCase();

// 🔥 BOT WIZARD (PDF & WATERMARK)
const addProductWizard = new Scenes.WizardScene('ADD_PRODUCT_SCENE',
  (ctx) => { ctx.reply('📚 1. eBook/Manuscript Title?'); return ctx.wizard.next(); },
  (ctx) => { ctx.wizard.state.name = ctx.message.text; ctx.reply('💵 2. Price in BDT (৳)?'); return ctx.wizard.next(); },
  (ctx) => { ctx.wizard.state.price = parseFloat(ctx.message.text); ctx.reply('🪄 3. Description?'); return ctx.wizard.next(); },
  (ctx) => { ctx.wizard.state.abilities = ctx.message.text; ctx.reply('🔒 4. Watermark Text? (e.g., Do Not Copy)'); return ctx.wizard.next(); },
  (ctx) => { ctx.wizard.state.watermark = ctx.message.text; ctx.reply('📸 5. Send Book Cover Photo:'); return ctx.wizard.next(); },
  (ctx) => { 
      if (!ctx.message.photo) { ctx.reply('❌ Photo required! Run /addproduct again.'); return ctx.scene.leave(); }
      ctx.wizard.state.imageId = ctx.message.photo[ctx.message.photo.length - 1].file_id; 
      ctx.reply('📁 6. Finally, Upload the eBook PDF File:'); return ctx.wizard.next(); 
  },
  async (ctx) => { 
      if (!ctx.message.document || ctx.message.document.mime_type !== 'application/pdf') { ctx.reply('❌ You MUST upload a valid PDF document! Try again.'); return ctx.scene.leave(); }
      ctx.wizard.state.pdfFileId = ctx.message.document.file_id; 
      const { name, price, abilities, watermark, imageId, pdfFileId } = ctx.wizard.state; 
      try {
          await prisma.product.create({ data: { name, price, abilities, watermark, imageId, pdfFileId, stock: 999999 } }); 
          ctx.reply(`✅ *eBook Published in Library!*`, { parse_mode: 'Markdown' }); 
      } catch(e) { ctx.reply(`❌ Error: ${e.message}`); }
      return ctx.scene.leave(); 
  }
);
const stage = new Scenes.Stage([addProductWizard]); bot.use(session()); bot.use(stage.middleware());
bot.start((ctx) => { ctx.reply(`🌟 *NOVA E-LIBRARY ADMIN*\nYour ID: \`${ctx.from.id}\``, { parse_mode: 'Markdown' }); });
bot.command('addproduct', (ctx) => { if (ctx.from.id.toString() !== ADMIN_ID) return; ctx.scene.enter('ADD_PRODUCT_SCENE'); });

async function processDeposit(id, action) {
  const dep = await prisma.deposit.findUnique({ where: { id }, include: { user: true } });
  if (dep && dep.status === 'PENDING') {
    if (action === 'APPROVE') {
      if (dep.user.referredBy && !dep.user.referralRewardPaid) {
          const pastDeps = await prisma.deposit.findMany({ where: { userId: dep.userId, status: 'APPROVED' } });
          const totalDeps = pastDeps.reduce((sum, d) => sum + d.amountBdt, 0) + dep.amountBdt;
          if (totalDeps >= 400.0) { 
              const referrer = await prisma.user.findUnique({ where: { refCode: dep.user.referredBy } }); 
              if (referrer) await prisma.user.update({ where: { id: referrer.id }, data: { balanceBdt: { increment: 100.0 } } }); 
              await prisma.user.update({ where: { id: dep.userId }, data: { referralRewardPaid: true } }); 
          }
      }
      await prisma.user.update({ where: { id: dep.userId }, data: { balanceBdt: { increment: dep.amountBdt } } }); 
      await prisma.deposit.update({ where: { id }, data: { status: 'APPROVED' } }); return { success: true, msg: `Approved: ৳${dep.amountBdt}` };
    } else { await prisma.deposit.update({ where: { id }, data: { status: 'REJECTED' } }); return { success: true, msg: 'Rejected' }; }
  } return { success: false, msg: 'Error' };
}
bot.action(/approve_(.+)/, async (ctx) => { const res = await processDeposit(parseInt(ctx.match[1]), 'APPROVE'); ctx.editMessageText(`✅ ${res.msg}`); });
bot.action(/reject_(.+)/, async (ctx) => { const res = await processDeposit(parseInt(ctx.match[1]), 'REJECT'); ctx.editMessageText(`❌ ${res.msg}`); });

// 🔥 SECURE PDF PROXY ROUTE
app.post('/api/get-pdf', async (req, res) => {
    const { userId, productId } = req.body;
    try {
        const purchase = await prisma.purchase.findFirst({ where: { userId: parseInt(userId), productId: parseInt(productId) }, include: { product: true } });
        if (!purchase) return res.status(403).json({ error: "Access Denied" });
        const fileLink = await bot.telegram.getFileLink(purchase.product.pdfFileId);
        const response = await fetch(fileLink.href);
        const buffer = await response.buffer();
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('X-Watermark-Text', purchase.product.watermark || 'CONFIDENTIAL COPY');
        res.send(buffer);
    } catch(e) { res.status(500).json({ error: "Failed to load manuscript." }); }
});

// 🔥 FIXED: GMAIL SAFE EMAIL TEMPLATES (No gradients, simple tables/divs)
const emailHeader = `<div style="max-width: 600px; margin: 0 auto; background-color: #0b1121; border-radius: 10px; overflow: hidden; border: 1px solid #1e293b; font-family: Arial, sans-serif;"><div style="background-color: #2563eb; padding: 20px; text-align: center;"><h1 style="color: #ffffff; margin: 0; font-size: 24px; font-weight: bold;">NOVA E-LIBRARY</h1></div><div style="padding: 30px; color: #e2e8f0;">`;
const emailFooter = `</div><div style="background-color: #0f172a; padding: 15px; text-align: center; border-top: 1px solid #1e293b;"><p style="color: #64748b; font-size: 12px; margin: 0;">© ${new Date().getFullYear()} NOVA LIBRARY.</p></div></div>`;

app.post('/api/register', async (req, res) => {
    try {
        const { name, email, password, country, refCode } = req.body;
        let ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress; if(ip && ip.includes(',')) ip = ip.split(',')[0];
        const ipCount = await prisma.user.count({ where: { ipAddress: ip } });
        if (ipCount >= 5) return res.status(400).json({ success: false, error: 'Device limit reached (Max 5).' });
        let referredBy = null;
        if (refCode) { const r = await prisma.user.findUnique({ where: { refCode: refCode.toUpperCase() } }); if (r) { referredBy = r.refCode; await prisma.user.update({ where: { id: r.id }, data: { refCount: { increment: 1 } } }); } }
        
        const verifyToken = crypto.randomBytes(32).toString('hex');
        await prisma.user.create({ data: { firstName: name, email, password, country, refCode: generateRefCode(), referredBy, ipAddress: ip, verifyToken, isVerified: false } });
        
        const host = req.headers['x-forwarded-host'] || req.get('host');
        const verifyLink = `https://${host}/api/verify-email/${verifyToken}`;
        
        // 🔥 VERY SIMPLE HTML SO GMAIL DOES NOT STRIP THE LINK
        const mailOptions = { 
            from: `"NOVA LIBRARY" <${process.env.EMAIL_USER}>`, 
            to: email, 
            subject: 'Verify Your Identity', 
            html: `${emailHeader}
                  <h2 style="color: #ffffff;">Welcome, ${name}!</h2>
                  <p>Please verify your email address by clicking the button below:</p>
                  <div style="text-align: center; margin: 30px 0;">
                      <a href="${verifyLink}" style="display: inline-block; background-color: #3b82f6; color: #ffffff; padding: 12px 30px; text-decoration: none; border-radius: 5px; font-weight: bold; font-size: 16px;">VERIFY ACCOUNT</a>
                  </div>
                  <p style="color: #94a3b8; font-size: 13px;">If the button doesn't work, copy and paste this link into your browser:</p>
                  <p style="background-color: #1e293b; padding: 10px; border-radius: 5px; word-break: break-all; color: #3b82f6; font-size: 12px;">${verifyLink}</p>
                  ${emailFooter}` 
        };
        if(process.env.EMAIL_USER && process.env.EMAIL_PASS) await transporter.sendMail(mailOptions);
        res.json({ success: true, message: 'Check your email to verify account.' });
    } catch(e) { res.status(400).json({ success: false, error: 'Email exists.' }); }
});

app.get('/api/verify-email/:token', async (req, res) => {
    const user = await prisma.user.findFirst({ where: { verifyToken: req.params.token } });
    if (!user) return res.status(400).send('<h2 style="color:#ef4444;text-align:center;margin-top:20%;">❌ Invalid Token!</h2>');
    await prisma.user.update({ where: { id: user.id }, data: { isVerified: true, verifyToken: null } });
    res.send('<h2 style="color:#10b981;text-align:center;margin-top:20%;">✅ Verified! Redirecting...</h2><script>setTimeout(()=>window.location.href="/login", 2000);</script>');
});

app.post('/api/forgot-password', async (req, res) => {
    const user = await prisma.user.findUnique({ where: { email: req.body.email } });
    if (!user) return res.json({ success: false, error: 'Email not found.' });
    const resetToken = crypto.randomBytes(32).toString('hex'); const resetCode = Math.floor(100000 + Math.random() * 900000).toString(); const resetExpiry = new Date(Date.now() + 3600000);
    await prisma.user.update({ where: { id: user.id }, data: { resetToken, resetCode, resetExpiry } });
    
    const host = req.headers['x-forwarded-host'] || req.get('host');
    const resetLink = `https://${host}/reset-password/${resetToken}`;
    
    const mailOptions = { 
        from: `"NOVA SECURITY" <${process.env.EMAIL_USER}>`, 
        to: user.email, 
        subject: 'Password Reset', 
        html: `${emailHeader}
              <h2 style="color: #ef4444;">Password Reset</h2>
              <p>Your 6-digit code is:</p>
              <h1 style="color:#3b82f6;text-align:center;font-size:40px;letter-spacing:5px;">${resetCode}</h1>
              <div style="text-align:center; margin: 30px 0;">
                  <a href="${resetLink}" style="display:inline-block;background-color:#ef4444;color:white;padding:12px 30px;border-radius:5px;text-decoration:none;font-weight:bold;">RESET VIA LINK</a>
              </div>
              <p style="color: #94a3b8; font-size: 13px;">Or copy link: <br><span style="color:#3b82f6;word-break:break-all;">${resetLink}</span></p>
              ${emailFooter}` 
    };
    try { await transporter.sendMail(mailOptions); res.json({ success: true }); } catch(e) { res.json({ success: false, error: 'SMTP Error.' }); }
});

app.post('/api/reset-password', async (req, res) => {
    const { identifier, newPassword } = req.body;
    const user = await prisma.user.findFirst({ where: { OR: [{ resetToken: identifier }, { resetCode: identifier }], resetExpiry: { gt: new Date() } } });
    if (!user) return res.json({ success: false, error: 'Invalid Code/Token.' });
    await prisma.user.update({ where: { id: user.id }, data: { password: newPassword, resetToken: null, resetCode: null, resetExpiry: null } });
    res.json({ success: true });
});

app.get('/reset-password/:token', (req, res) => { res.send(`<!DOCTYPE html><html lang="en" class="dark"><head><title>Reset Password</title><script src="https://cdn.tailwindcss.com"></script><script src="https://cdn.jsdelivr.net/npm/sweetalert2@11"></script></head><body class="bg-[#050b14] h-screen flex justify-center items-center text-white"><div class="bg-slate-900 p-8 rounded-[32px] w-full max-w-md text-center border border-slate-800 shadow-2xl"><h2 class="text-3xl font-black mb-2">New Password</h2><input type="password" id="nPass" placeholder="Enter new password" class="w-full bg-slate-800 border border-slate-700 rounded-xl px-5 py-4 font-bold outline-none mb-6 text-center"><button onclick="resetP()" class="w-full bg-blue-600 py-4 rounded-xl font-black uppercase">Update Password</button></div><script>async function resetP() { const pass = document.getElementById('nPass').value; if(!pass)return; const res = await fetch('/api/reset-password', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({identifier:'${req.params.token}', newPassword:pass})}); const data = await res.json(); if(data.success) {Swal.fire({title:'Success',icon:'success',background:'#1e293b',color:'#fff'}).then(()=>window.location.href='/login');} else Swal.fire({title:'Error',text:data.error,icon:'error',background:'#1e293b',color:'#fff'}); }</script></body></html>`); });

app.post('/api/checkout', async (req, res) => {
    const { userId, cartItems, promoCode } = req.body;
    try {
      const user = await prisma.user.findUnique({ where: { id: parseInt(userId) }, include: { purchases: true } });
      if(user.isBanned) return res.status(403).json({ success: false, error: 'Banned!' });
      const isVip = user.isVip && user.vipExpiry && new Date(user.vipExpiry) > new Date();
      let disc = 1; if(promoCode && !isVip) { const p = await prisma.promo.findUnique({ where: { code: promoCode.toUpperCase() } }); if(p) disc = 1 - (p.discount/100); }
      
      let total = 0; let itemsToBuy = [];
      for (let pId of [...new Set(cartItems)]) {
        const prod = await prisma.product.findUnique({ where: { id: parseInt(pId) } });
        if(!prod) continue;
        if(user.purchases.some(p => p.productId === prod.id)) return res.json({ success: false, error: `You already own ${prod.name}!` });
        let pPrice = isVip ? 0 : parseFloat(prod.price) * disc; total += pPrice; itemsToBuy.push(prod);
      }
      if(itemsToBuy.length === 0) return res.json({ success: false, error: 'No valid items.' });
      if(user.balanceBdt < total) return res.json({ success: false, error: 'Insufficient ৳ ! Please add fund.' });
      
      await prisma.user.update({ where: { id: user.id }, data: { balanceBdt: { decrement: total } } });
      for (let itm of itemsToBuy) { await prisma.purchase.create({ data: { userId: user.id, productId: itm.id, pricePaid: isVip?0:parseFloat(itm.price)*disc } }); }
      res.json({ success: true, newBalance: user.balanceBdt - total });
    } catch(e) { res.status(500).json({ success: false, error: 'Server Error' }); }
});

app.post('/api/login', async (req, res) => { const user = await prisma.user.findUnique({ where: { email: req.body.email } }); if (user && user.password === req.body.password) { if(user.isBanned) return res.status(403).json({ success: false, error: 'Banned' }); if(!user.isVerified) return res.status(403).json({ success: false, error: 'Please verify your email.' }); res.json({ success: true, user: { id: user.id, name: user.firstName, email: user.email, balanceBdt: user.balanceBdt, refCode: user.refCode, isVip: user.isVip, role: user.role, avatar: user.avatar, refCount: user.refCount } }); } else res.status(401).json({ success: false, error: 'Invalid credentials' }); });
app.get('/api/notices', async (req, res) => res.json(await prisma.notice.findMany({ where: { isActive: true } }))); 
app.get('/api/products', async (req, res) => res.json(await prisma.product.findMany({ orderBy: { createdAt: 'desc' } }))); 
app.get('/api/photo/:fileId', async (req, res) => { try { const link = await bot.telegram.getFileLink(req.params.fileId); res.redirect(link.href); } catch(e) { res.status(404).send('Not found'); } });
app.post('/api/promo', async (req, res) => { const p = await prisma.promo.findUnique({ where: { code: req.body.code.toUpperCase() } }); if(p && p.isActive) res.json({ success: true, discount: p.discount }); else res.json({ success: false, error: 'Invalid Code!' }); });
app.post('/api/buy-vip', async (req, res) => { const u = await prisma.user.findUnique({ where: { id: parseInt(req.body.userId) } }); if(!u || u.balanceBdt < 3000) return res.json({ success: false, error: 'Insufficient funds.' }); const expiry = new Date(); expiry.setDate(expiry.getDate() + 30); await prisma.user.update({ where: { id: u.id }, data: { balanceBdt: { decrement: 3000 }, isVip: true, vipExpiry: expiry } }); res.json({ success: true, newBalance: u.balanceBdt - 3000 }); });
app.get('/api/user/:id', async (req, res) => { const user = await prisma.user.findUnique({ where: { id: parseInt(req.params.id) } }); if(user) res.json({ success: true, balanceBdt: user.balanceBdt, refCode: user.refCode, isVip: user.isVip, isBanned: user.isBanned, role: user.role, avatar: user.avatar, refCount: user.refCount }); else res.json({ success: false }); });
app.post('/api/user/update', async (req, res) => { const { userId, email, password, avatar } = req.body; try { const data = {}; if (email) data.email = email; if (password) data.password = password; if (avatar !== undefined) data.avatar = avatar; await prisma.user.update({ where: { id: parseInt(userId) }, data }); res.json({ success: true }); } catch(e) { res.json({ success: false, error: 'Update failed.' }); } });
app.get('/api/library/:userId', async (req, res) => { res.json(await prisma.purchase.findMany({ where: { userId: parseInt(req.params.userId) }, include: { product: true }, orderBy: { createdAt: 'desc' } })); });
app.get('/api/history/:userId', async (req, res) => { res.json(await prisma.deposit.findMany({ where: { userId: parseInt(req.params.userId) }, orderBy: { createdAt: 'desc' } })); });
app.post('/api/deposit', async (req, res) => { const { userId, method, amountBdt, senderNumber, trxId } = req.body; try { const dep = await prisma.deposit.create({ data: { userId: parseInt(userId), method, amountBdt: parseFloat(amountBdt), senderNumber, trxId } }); const user = await prisma.user.findUnique({ where: { id: parseInt(userId) } }); if(ADMIN_ID) bot.telegram.sendMessage(ADMIN_ID, `💰 *FUND REQUEST*\n\n👤 User: ${user.firstName}\n💵 Amount: ৳${amountBdt}\n💳 Gateway: ${method.toUpperCase()}\n📱 Sender: ${senderNumber}\n🔢 TrxID: \`${trxId}\``, { parse_mode: 'Markdown', reply_markup: { inline_keyboard: [[{ text: '✅ Approve', callback_data: `approve_${dep.id}` }, { text: '❌ Reject', callback_data: `reject_${dep.id}` }]] } }); res.json({ success: true }); } catch(e) { res.json({ success: false, error: 'TrxID already exists' }); } });

app.post('/api/admin/login', (req, res) => { if (req.body.password === (process.env.ADMIN_PASSWORD || 'Ananto01@$')) res.json({ success: true }); else res.status(401).json({ success: false }); });
app.get('/api/admin/stats', async (req, res) => { const recentPurchases = await prisma.purchase.findMany({ take: 30 }); let revenue = recentPurchases.reduce((acc, p) => acc + p.pricePaid, 0); res.json({ users: await prisma.user.count(), deposits: await prisma.deposit.findMany({ include: { user: true }, take: 20, orderBy: { createdAt: 'desc' } }), products: await prisma.product.findMany(), promos: await prisma.promo.findMany(), userList: await prisma.user.findMany({ take: 20, orderBy: { createdAt: 'desc' } }), revenue }); });
app.post('/api/admin/user/action', async (req, res) => { if (req.body.password !== (process.env.ADMIN_PASSWORD || 'Ananto01@$')) return res.status(403).json({ error: 'Unauthorized' }); if(req.body.action === 'ban') { const u = await prisma.user.findUnique({where:{id:parseInt(req.body.id)}}); await prisma.user.update({where:{id:parseInt(req.body.id)}, data:{isBanned:!u.isBanned}}); } else if(req.body.action === 'balance') { await prisma.user.update({where:{id:parseInt(req.body.id)}, data:{balanceBdt:parseFloat(req.body.amount)}}); } else if(req.body.action === 'role') { await prisma.user.update({where:{id:parseInt(req.body.id)}, data:{role:req.body.role}}); } res.json({success:true}); });
app.post('/api/admin/deposit/action', async (req, res) => { if (req.body.password !== (process.env.ADMIN_PASSWORD || 'Ananto01@$')) return res.status(403).json({ error: 'Unauthorized' }); const result = await processDeposit(parseInt(req.body.id), req.body.action); res.json(result); });
app.delete('/api/admin/product/:id', async (req, res) => { try { await prisma.product.delete({ where: { id: parseInt(req.params.id) } }); res.json({ success: true }); } catch(e) { res.status(500).json({ success: false }); } });
app.post('/api/admin/promo', async (req, res) => { await prisma.promo.create({ data: { code: req.body.code.toUpperCase(), discount: parseInt(req.body.discount) } }); res.json({success:true}); });
app.delete('/api/admin/promo/:id', async (req, res) => { await prisma.promo.delete({ where: { id: parseInt(req.params.id) } }); res.json({success:true}); });
app.post('/api/admin/notice', async (req, res) => { await prisma.notice.create({ data: { text: req.body.text } }); res.json({ success: true }); });
app.get('/api/admin/settings', (req, res) => res.json({ isMaintenance }));
app.post('/api/admin/settings', (req, res) => { if (req.body.password !== (process.env.ADMIN_PASSWORD || 'Ananto01@$')) return res.status(403).json({ error: 'Unauthorized' }); isMaintenance = req.body.status; res.json({ success: true }); });

app.get('/', (req, res) => res.sendFile(__dirname + '/index.html'));
app.get('/login', (req, res) => res.sendFile(__dirname + '/login.html'));
app.get('/admin', (req, res) => res.sendFile(__dirname + '/admin.html')); 
app.get('/reader', (req, res) => res.sendFile(__dirname + '/reader.html')); 

app.listen(8080);
bot.launch();
