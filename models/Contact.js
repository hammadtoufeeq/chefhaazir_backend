import mongoose from 'mongoose'

// A message sent from the Contact page by a logged-in user.
// Name and email are copied from the user's account, never from the request.
const contactSchema = new mongoose.Schema(
    {
        user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
        name: { type: String, required: true, trim: true },
        email: { type: String, required: true, trim: true, lowercase: true },
        role: { type: String, required: true },
        subject: { type: String, required: true, trim: true, maxlength: 120 },
        message: { type: String, required: true, trim: true, maxlength: 1000 },
        // pending: saved, email not sent yet / sent: emailed to the team / failed: saved but the email failed
        emailStatus: { type: String, enum: ['pending', 'sent', 'failed'], default: 'pending' },
        emailError: { type: String }
    },
    { timestamps: true }
)

// Used by the "5 messages per hour" limit
contactSchema.index({ user: 1, createdAt: -1 })

const Contact = mongoose.model('Contact', contactSchema)

export default Contact
