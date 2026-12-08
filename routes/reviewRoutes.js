import express from 'express'
import { createReview, getChefReviews, getMyReviews } from '../controllers/reviewController.js'
import { protect, requireRole } from '../middleware/authMiddleware.js'
import { validate } from '../middleware/validate.js'
import { createReviewSchema } from '../zod-validator/review_zod_schema.js'

const router = express.Router()

// Customer or chef of a completed booking
router.post('/', protect, requireRole('user', 'chef'), validate(createReviewSchema), createReview)
router.get('/mine', protect, requireRole('user', 'chef'), getMyReviews)

// Public: what customers said about a chef
router.get('/chef/:chefProfileId', getChefReviews)

export default router
