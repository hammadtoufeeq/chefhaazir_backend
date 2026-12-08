import mongoose from 'mongoose'
import Review from '../models/Review.js'
import Booking from '../models/Booking.js'
import ChefProfile from '../models/ChefProfile.js'
import User from '../models/User.js'

// Reviews are allowed on completed bookings, for this long after completion
export const REVIEW_WINDOW_DAYS = 14
const REVIEW_WINDOW_MS = REVIEW_WINDOW_DAYS * 24 * 60 * 60 * 1000

const httpError = (message, statusCode) => {
    const error = new Error(message)
    error.statusCode = statusCode
    return error
}

// When a booking stops accepting reviews (completion time, or slot end for older data)
export const reviewDeadline = (booking) => {
    const base = booking.completedAt || booking.slotEnd
    return base ? new Date(new Date(base).getTime() + REVIEW_WINDOW_MS) : null
}
export const reviewOpen = (booking) => booking.status === 'completed' && reviewDeadline(booking) > new Date()

// First name and initial only, e.g. "Ali R."
const shortName = (name = '') => {
    const [first = 'Customer', last = ''] = name.trim().split(/\s+/)
    return last ? `${first} ${last[0].toUpperCase()}.` : first
}

// Recalculate the average and count, and store them on the chef profile or the customer
const refreshRating = async (revieweeId, direction) => {
    const [row] = await Review.aggregate([
        { $match: { reviewee: new mongoose.Types.ObjectId(revieweeId), direction } },
        { $group: { _id: null, avg: { $avg: '$rating' }, count: { $sum: 1 } } }
    ])
    const ratingAverage = row ? Math.round(row.avg * 10) / 10 : 0
    const ratingCount = row ? row.count : 0
    if (direction === 'customer_to_chef') {
        await ChefProfile.updateOne({ user: revieweeId }, { ratingAverage, ratingCount })
    } else {
        await User.updateOne({ _id: revieweeId }, { ratingAverage, ratingCount })
    }
    return { ratingAverage, ratingCount }
}

// POST /api/reviews  { bookingId, rating, comment }   (customer or chef of the booking)
export const createReview = async (req, res) => {
    const { bookingId, rating, comment } = req.body
    const booking = await Booking.findById(bookingId)
    if (!booking) throw httpError('Booking not found', 404)

    const isCustomer = booking.customer.equals(req.user._id)
    const isChef = booking.chef.equals(req.user._id)
    if (!isCustomer && !isChef) throw httpError('You can only review your own bookings', 403)
    if (booking.status !== 'completed') throw httpError('You can review a booking once it is completed', 400)
    if (reviewDeadline(booking) <= new Date()) throw httpError(`Reviews close ${REVIEW_WINDOW_DAYS} days after the booking is completed`, 400)

    const direction = isCustomer ? 'customer_to_chef' : 'chef_to_customer'
    const reviewee = isCustomer ? booking.chef : booking.customer

    let review
    try {
        review = await Review.create({ booking: booking._id, reviewer: req.user._id, reviewee, direction, rating, comment: comment || undefined })
    } catch (error) {
        if (error.code === 11000) throw httpError('You have already reviewed this booking', 409)
        throw error
    }
    const summary = await refreshRating(reviewee, direction)

    res.status(201).json({
        status: 'success',
        message: 'Thank you for your review',
        review: { id: review._id, rating: review.rating, comment: review.comment, createdAt: review.createdAt },
        summary
    })
}

// GET /api/reviews/chef/:chefProfileId?page=&limit=   (public: what customers said about a chef)
export const getChefReviews = async (req, res) => {
    const { chefProfileId } = req.params
    if (!mongoose.isValidObjectId(chefProfileId)) throw httpError('Invalid chef id', 400)
    const page = Math.max(1, Number(req.query.page) || 1)
    const limit = Math.min(20, Math.max(1, Number(req.query.limit) || 6))

    const profile = await ChefProfile.findById(chefProfileId).select('user ratingAverage ratingCount')
    if (!profile) throw httpError('Chef not found', 404)

    const filter = { reviewee: profile.user, direction: 'customer_to_chef' }
    const [total, reviews, breakdown] = await Promise.all([
        Review.countDocuments(filter),
        Review.find(filter).populate('reviewer', 'name avatar').sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit),
        Review.aggregate([{ $match: filter }, { $group: { _id: '$rating', count: { $sum: 1 } } }])
    ])

    res.status(200).json({
        status: 'success',
        summary: {
            ratingAverage: profile.ratingAverage,
            ratingCount: profile.ratingCount,
            stars: Object.fromEntries([5, 4, 3, 2, 1].map((s) => [s, breakdown.find((b) => b._id === s)?.count || 0]))
        },
        reviews: reviews.map((r) => ({ id: r._id, rating: r.rating, comment: r.comment, reviewer: shortName(r.reviewer?.name), reviewerPhoto: r.reviewer?.avatar || null, createdAt: r.createdAt })),
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }
    })
}

// GET /api/reviews/mine
//   customers: the reviews they gave
//   chefs: the reviews they gave and the reviews customers gave them
// A customer never sees ratings chefs gave them.
export const getMyReviews = async (req, res) => {
    const given = await Review.find({ reviewer: req.user._id })
        .populate('reviewee', 'name')
        .populate('booking', 'date slot')
        .sort({ createdAt: -1 })
        .limit(50)
    const result = {
        status: 'success',
        given: given.map((r) => ({ id: r._id, rating: r.rating, comment: r.comment, about: r.reviewee?.name, booking: r.booking, createdAt: r.createdAt }))
    }

    if (req.user.role === 'chef') {
        const received = await Review.find({ reviewee: req.user._id, direction: 'customer_to_chef' })
            .populate('reviewer', 'name')
            .populate('booking', 'date slot')
            .sort({ createdAt: -1 })
            .limit(50)
        const profile = await ChefProfile.findOne({ user: req.user._id }).select('ratingAverage ratingCount')
        result.received = received.map((r) => ({ id: r._id, rating: r.rating, comment: r.comment, reviewer: shortName(r.reviewer?.name), booking: r.booking, createdAt: r.createdAt }))
        result.summary = { ratingAverage: profile?.ratingAverage || 0, ratingCount: profile?.ratingCount || 0 }
    }

    res.status(200).json(result)
}

// Adds { review: { rating, comment } | null, reviewOpen, reviewDeadline } to each booking,
// for the person asking. Used by the booking list endpoints.
export const attachReviewState = async (bookings, reviewerId) => {
    const completedIds = bookings.filter((b) => b.status === 'completed').map((b) => b._id)
    const mine = completedIds.length
        ? await Review.find({ booking: { $in: completedIds }, reviewer: reviewerId }).select('booking rating comment')
        : []
    const byBooking = new Map(mine.map((r) => [String(r.booking), r]))
    return bookings.map((b) => {
        const r = byBooking.get(String(b._id))
        return {
            ...b,
            review: r ? { rating: r.rating, comment: r.comment } : null,
            reviewOpen: !r && reviewOpen(b),
            reviewDeadline: b.status === 'completed' ? reviewDeadline(b) : null
        }
    })
}
