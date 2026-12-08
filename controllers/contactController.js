import Contact from '../models/Contact.js'
import { getTransporter, escapeHtml, oneLine } from '../utils/mailer.js'

const LIMIT_PER_HOUR = 5
const HOUR = 60 * 60 * 1000

const httpError = (message, statusCode) => {
    const error = new Error(message)
    error.statusCode = statusCode
    return error
}

const roleLabel = { user: 'Customer', chef: 'Chef', grocery_owner: 'Grocery owner', admin: 'Admin' }

// ---------- Logged-in user: send a message to the Chef Haazir team ----------

export const sendContactMessage = async (req, res) => {
    const { subject, message } = req.body
    const user = req.user

    const to = process.env.CONTACT_TO_EMAIL
    if (!to) {
        throw httpError('The contact form is not set up on the server yet', 503)
    }
    // Check email settings before saving, so a missing setup doesn't use up the user's limit
    const transporter = getTransporter()

    // Limit: 5 messages per user per hour, counted in the database (works across Vercel instances)
    const recentCount = await Contact.countDocuments({ user: user._id, createdAt: { $gte: new Date(Date.now() - HOUR) } })
    if (recentCount >= LIMIT_PER_HOUR) {
        throw httpError(`You can send up to ${LIMIT_PER_HOUR} messages an hour. Please try again later.`, 429)
    }

    // Save first, so the message is never lost even if the email fails
    const contact = await Contact.create({
        user: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        subject,
        message
    })

    const safe = {
        name: escapeHtml(user.name),
        email: escapeHtml(user.email),
        role: escapeHtml(roleLabel[user.role] || user.role),
        subject: escapeHtml(subject),
        message: escapeHtml(message).replace(/\r?\n/g, '<br>')
    }

    // Await the send before responding: on Vercel the function stops once the response is sent
    try {
        await transporter.sendMail({
            from: `"Chef Haazir Contact" <${process.env.EMAIL_USER}>`,
            to,
            replyTo: { name: oneLine(user.name), address: user.email },
            subject: `Chef Haazir: ${oneLine(subject)}`,
            text: `From: ${oneLine(user.name)} <${user.email}> (${roleLabel[user.role] || user.role})\nSubject: ${oneLine(subject)}\n\n${message}\n\nMessage id: ${contact._id}`,
            html: `
                <div style="font-family:Arial,sans-serif;font-size:14px;color:#1d2b24;line-height:1.5">
                    <h2 style="margin:0 0 12px;color:#17392C">New message from the Contact page</h2>
                    <p style="margin:0"><strong>From:</strong> ${safe.name} &lt;${safe.email}&gt;</p>
                    <p style="margin:0"><strong>Account:</strong> ${safe.role}</p>
                    <p style="margin:0 0 12px"><strong>Subject:</strong> ${safe.subject}</p>
                    <div style="padding:12px 14px;background:#FAF6EE;border:1px solid #E9E3D3;border-radius:8px">${safe.message}</div>
                    <p style="margin:12px 0 0;color:#5E6B63;font-size:12px">Reply to this email to answer ${safe.name} directly. Message id: ${contact._id}</p>
                </div>`
        })
    } catch (err) {
        contact.emailStatus = 'failed'
        contact.emailError = err.message?.slice(0, 300)
        await contact.save()
        console.log(`Contact email failed: ${err.message}`)
        throw httpError('Your message was saved but could not be emailed right now. Please try again later.', 502)
    }

    contact.emailStatus = 'sent'
    await contact.save()

    res.status(201).json({ status: 'success', message: 'Your message has been sent. We will reply by email.' })
}
