import express from 'express'
import { createBooking, getMyBookings, getMyBookingNotifications, getChefBookings, getChefNotifications, getBookingById, acceptBooking, rejectBooking, cancelBooking, completeBooking, requestGroceryReturn } from '../controllers/bookingController.js'
import { protect, requireRole } from '../middleware/authMiddleware.js'
import { validate } from '../middleware/validate.js'
import { createBookingSchema, cancelBookingSchema } from '../zod-validator/booking_zod_schema.js'

const router = express.Router()

router.post('/', protect, requireRole('user'), validate(createBookingSchema), createBooking)
router.get('/notifications', protect, requireRole('user'), getMyBookingNotifications)
router.get('/mine', protect, requireRole('user'), getMyBookings)
router.get('/chef/notifications', protect, requireRole('chef'), getChefNotifications)
router.get('/chef', protect, requireRole('chef'), getChefBookings)
router.get('/:id', protect, getBookingById)
router.patch('/:id/accept', protect, requireRole('chef'), acceptBooking)
router.patch('/:id/reject', protect, requireRole('chef'), rejectBooking)
router.patch('/:id/cancel', protect, requireRole('user', 'chef', 'admin'), validate(cancelBookingSchema), cancelBooking)
router.patch('/:id/complete', protect, requireRole('chef'), completeBooking)
router.patch('/:id/grocery-return', protect, requireRole('chef'), requestGroceryReturn)

export default router
