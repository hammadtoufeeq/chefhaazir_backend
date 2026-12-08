import nodemailer from 'nodemailer'

// Gmail SMTP. EMAIL_PASS must be a Gmail App Password (Google account > Security > App passwords),
// not the normal Gmail password.
let transporter = null

export const getTransporter = () => {
    if (!process.env.EMAIL_USER || !process.env.EMAIL_PASS) {
        const error = new Error('Email is not set up on the server yet')
        error.statusCode = 503
        throw error
    }
    if (!transporter) {
        transporter = nodemailer.createTransport({
            service: 'gmail',
            auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS }
        })
    }
    return transporter
}

// Makes user text safe to put inside an HTML email
export const escapeHtml = (text = '') => String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

// Removes line breaks so text can't add extra email headers
export const oneLine = (text = '') => String(text).replace(/[\r\n]+/g, ' ').trim()
