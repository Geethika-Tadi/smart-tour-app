const nodemailer = require('nodemailer');

let transporter = null;

const initTransporter = async () => {
  if (process.env.SMTP_USER && process.env.SMTP_PASS) {
    try {
      const cleanPass = process.env.SMTP_PASS.replace(/\s+/g, '');
      const userEmail = process.env.SMTP_USER.trim();
      const isGmail = userEmail.includes('@gmail.com') || (process.env.SMTP_HOST || '').includes('gmail');

      const config = isGmail
        ? {
            service: 'gmail',
            auth: {
              user: userEmail,
              pass: cleanPass,
            },
          }
        : {
            host: process.env.SMTP_HOST || 'smtp.gmail.com',
            port: process.env.SMTP_PORT ? parseInt(process.env.SMTP_PORT) : 587,
            secure: process.env.SMTP_SECURE === 'true',
            auth: {
              user: userEmail,
              pass: cleanPass,
            },
          };

      transporter = nodemailer.createTransport(config);
      console.log(`📧 [EmailService] Authenticated with SMTP server (${userEmail})`);
      return;
    } catch (e) {
      console.warn(`⚠️ [EmailService] SMTP init error: ${e.message}`);
    }
  }

  // Fallback for local testing if SMTP env vars are not set
  try {
    const testPromise = nodemailer.createTestAccount();
    const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('Ethereal timeout')), 3000));
    const testAccount = await Promise.race([testPromise, timeoutPromise]);

    transporter = nodemailer.createTransport({
      host: 'smtp.ethereal.email',
      port: 587,
      secure: false,
      auth: {
        user: testAccount.user,
        pass: testAccount.pass,
      },
    });
    console.log(`📧 [EmailService] Test mode active (Set SMTP_USER & SMTP_PASS for live Gmail)`);
  } catch (err) {
    transporter = nodemailer.createTransport({ jsonTransport: true });
  }
};

const sendOtpEmail = async (toEmail, otp, userName = 'Traveler') => {
  try {
    if (!transporter) {
      await initTransporter();
    }

    const htmlContent = `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <style>
          body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #0f1923; color: #ffffff; padding: 20px; }
          .container { max-width: 520px; margin: 0 auto; background: #132230; border: 1px solid #1f3a52; border-radius: 16px; overflow: hidden; }
          .header { background: linear-gradient(135deg, #0097d6, #00c4a7); padding: 26px; text-align: center; }
          .header h1 { margin: 0; color: #ffffff; font-size: 24px; letter-spacing: 1px; }
          .body { padding: 30px 24px; }
          .greeting { font-size: 16px; color: #e0f0ff; margin-bottom: 14px; }
          .otp-container { text-align: center; margin: 26px 0; }
          .otp-box { display: inline-block; background: #0b1520; border: 2px dashed #00c4a7; border-radius: 12px; padding: 14px 28px; font-size: 32px; font-weight: 700; letter-spacing: 8px; color: #00c4a7; }
          .note { font-size: 13px; color: #7ab8d4; line-height: 1.6; margin-bottom: 20px; text-align: center; }
          .badge { display: inline-block; background: rgba(0, 196, 167, 0.15); border: 1px solid #00c4a7; color: #00c4a7; font-size: 11px; font-weight: 700; padding: 4px 14px; border-radius: 20px; }
          .footer { background: #0d1722; padding: 16px; text-align: center; font-size: 11px; color: #567b95; border-top: 1px solid #1f3a52; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1>🔐 SmartTour Account Verification</h1>
          </div>
          <div class="body">
            <p class="greeting">Hello <strong>${userName}</strong>,</p>
            <p style="color:#a8d8ea;font-size:14px;line-height:1.6;">
              Here is your 6-digit SmartTour Verification Code to complete your account registration:
            </p>
            
            <div class="otp-container">
              <div class="otp-box">${otp}</div>
            </div>

            <div style="text-align:center;margin-bottom:18px;">
              <span class="badge">🛡️ Valid for 10 minutes</span>
            </div>

            <p class="note">
              Please enter this code on the verification screen to activate your account. If you did not make this request, please ignore this email. Never share your OTP with anyone.
            </p>
          </div>
          <div class="footer">
            &copy; ${new Date().getFullYear()} SmartTour India. All rights reserved.
          </div>
        </div>
      </body>
      </html>
    `;

    const senderEmail = process.env.SMTP_USER || 'no-reply@smarttour.in';
    const mailOptions = {
      from: `"SmartTour India" <${senderEmail}>`,
      to: toEmail,
      subject: `🔐 ${otp} is your SmartTour Verification Code`,
      text: `Hello ${userName},\n\nYour 6-digit verification code is: ${otp}\n\nIt is valid for 10 minutes.\n\nSmartTour Team`,
      html: htmlContent,
    };

    const sendTask = transporter.sendMail(mailOptions);
    const timeoutTask = new Promise((_, reject) => setTimeout(() => reject(new Error('Email dispatch timed out (12s)')), 12000));

    const info = await Promise.race([sendTask, timeoutTask]);
    console.log(`\n======================================================`);
    console.log(`✉️ [OTP Email Dispatched to Inbox]`);
    console.log(`Recipient: ${toEmail} | MessageId: ${info.messageId}`);
    console.log(`======================================================\n`);

    return {
      sent: true,
      messageId: info.messageId,
    };
  } catch (error) {
    console.error(`❌ [EmailService Error] Failed to send email to ${toEmail}: ${error.message}`);
    return {
      sent: false,
      error: error.message,
    };
  }
};

module.exports = {
  sendOtpEmail,
};
