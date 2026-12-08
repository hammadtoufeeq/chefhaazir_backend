import express from 'express'
import { sendContactMessage } from '../controllers/contactController.js'
import { protect } from '../middleware/authMiddleware.js'
import { validate } from '../middleware/validate.js'
import { contactSchema } from '../zod-validator/contact_zod_schema.js'

const router = express.Router()

// Any logged-in user
router.post('/', protect, validate(contactSchema), sendContactMessage)

export default router
