import { z } from 'zod'

export const createReviewSchema = z.object({
    bookingId: z.string('Booking is required').regex(/^[0-9a-fA-F]{24}$/, 'Invalid booking id'),
    rating: z.number('Rating is required').int('Rating must be a whole number').min(1, 'Rating must be 1 to 5 stars').max(5, 'Rating must be 1 to 5 stars'),
    comment: z.string('Comment must be text').trim().max(500, 'Comment cannot be more than 500 characters').optional()
})
