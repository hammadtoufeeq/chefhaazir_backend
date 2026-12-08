import mongoose from 'mongoose'

// One review per person per completed booking.
//   customer_to_chef: the customer rates the chef (public on the chef's profile)
//   chef_to_customer: the chef rates the customer (visible to chefs only)
const reviewSchema = new mongoose.Schema(
    {
        booking: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', required: true },
        reviewer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
        reviewee: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
        direction: { type: String, enum: ['customer_to_chef', 'chef_to_customer'], required: true },
        rating: { type: Number, required: true, min: 1, max: 5 },
        comment: { type: String, trim: true, maxlength: 500 }
    },
    { timestamps: true }
)

reviewSchema.index({ booking: 1, reviewer: 1 }, { unique: true })
reviewSchema.index({ reviewee: 1, direction: 1, createdAt: -1 })

const Review = mongoose.model('Review', reviewSchema)

export default Review
