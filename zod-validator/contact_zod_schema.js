import { z } from 'zod'

// Only subject and message come from the request. Name and email come from req.user.
// strict() rejects extra fields such as name or email in the body.
export const contactSchema = z.object({
    subject: z.string('Subject is required').trim().min(3, 'Subject must be at least 3 characters').max(120, 'Subject cannot be more than 120 characters'),
    message: z.string('Message is required').trim().min(10, 'Message must be at least 10 characters').max(1000, 'Message cannot be more than 1000 characters')
}).strict()
