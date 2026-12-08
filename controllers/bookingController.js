import mongoose from 'mongoose'
import { attachReviewState } from './reviewController.js'
import Booking, { refreshBookingStatuses } from '../models/Booking.js'
import ChefProfile from '../models/ChefProfile.js'
import GroceryStore from '../models/GroceryStore.js'
import GroceryItem from '../models/GroceryItem.js'
import { getSettings } from '../models/Setting.js'
import { getSlotTimes, todayInPakistan, addDays, SLOTS, HOUR, MINUTE } from '../utils/time.js'
import { bookingListQuerySchema, availabilityQuerySchema } from '../zod-validator/booking_zod_schema.js'
import { isChefPaymentBlocked } from '../utils/payments.js'

const BOOKING_WINDOW_HOURS = 2      // request at least 2 hours before the slot
const MAX_DAYS_AHEAD = 7            // book at most 7 days ahead
const RESPONSE_MINUTES = 15         // chef must answer within 15 minutes
const CANCEL_DEADLINE_MINUTES = 90  // cancellation closes 1.5 hours before the slot

const httpError = (message, statusCode) => {
    const error = new Error(message)
    error.statusCode = statusCode
    return error
}

// A chef is bookable only if approved, phone-verified and the account is active
const findBookableChef = async (chefProfileId) => {
    const profile = await ChefProfile.findOne({ _id: chefProfileId, approvalStatus: 'approved', phoneVerified: true })
        .populate('user', 'name status')
    if (!profile || profile.user.status !== 'active' || await isChefPaymentBlocked(profile.user._id)) {
        throw httpError('Chef not found or not available for booking', 404)
    }
    return profile
}

// ---------- Customer: create a booking request ----------

export const createBooking = async (req, res) => {
    const { chefId, date, slot, note, street, groceryItems = [] } = req.body
    const customer = req.user

    const chefProfile = await findBookableChef(chefId)
    const chefUserId = chefProfile.user._id

    // Time rules (all in Pakistan time)
    const { slotStart, slotEnd } = getSlotTimes(date, slot)
    if (slotStart.getTime() - Date.now() < BOOKING_WINDOW_HOURS * HOUR) {
        throw httpError(`Please book at least ${BOOKING_WINDOW_HOURS} hours before the slot starts`, 400)
    }
    if (date > addDays(todayInPakistan(), MAX_DAYS_AHEAD)) {
        throw httpError(`You can book at most ${MAX_DAYS_AHEAD} days ahead`, 400)
    }

    if (chefProfile.unavailableSlots.some((entry) => entry.date === date && entry.slot === slot)) {
        throw httpError('The chef is unavailable for this date and time. Please choose another slot', 409)
    }

    // Slot already taken by a confirmed booking?
    const locked = await Booking.findOne({ chef: chefUserId, date, slot, slotLocked: true })
    if (locked) {
        throw httpError('This slot is already booked. Please choose another slot', 409)
    }

    // Same customer already waiting for this chef and slot?
    await refreshBookingStatuses({ customer: customer._id, chef: chefUserId, date, slot })
    const duplicate = await Booking.findOne({ customer: customer._id, chef: chefUserId, date, slot, status: 'pending' })
    if (duplicate) {
        throw httpError('You already have a pending request for this chef and slot', 409)
    }

    // Address: the booking city is always the chef's city
    let bookingStreet = street
    if (!bookingStreet) {
        if (customer.city !== chefProfile.city) {
            throw httpError(`This chef works in ${chefProfile.city}. Please provide an address in ${chefProfile.city}`, 400)
        }
        bookingStreet = customer.address
    }

    // Groceries from the approved store in the chef's city (prices from the server)
    let groceryStore = null
    let bookingItems = []
    let grocerySubtotal = 0
    if (groceryItems.length > 0) {
        groceryStore = await GroceryStore.findOne({ city: chefProfile.city, approvalStatus: 'approved' })
        if (!groceryStore) {
            throw httpError(`Grocery is not available in ${chefProfile.city} yet`, 400)
        }

        const ids = groceryItems.map((g) => g.itemId)
        if (new Set(ids).size !== ids.length) {
            throw httpError('Each grocery item can be added only once. Change its quantity instead', 400)
        }

        const storeItems = await GroceryItem.find({ _id: { $in: ids }, store: groceryStore._id })
        for (const { itemId, quantity } of groceryItems) {
            const storeItem = storeItems.find((i) => i._id.equals(itemId))
            if (!storeItem) {
                throw httpError('One of the grocery items is not available in this store', 400)
            }
            if (!storeItem.inStock) {
                throw httpError(`${storeItem.name} is out of stock`, 400)
            }
            const lineTotal = storeItem.price * quantity
            bookingItems.push({
                item: storeItem._id,
                name: storeItem.name,
                unit: storeItem.unit,
                price: storeItem.price,
                quantity,
                lineTotal
            })
            grocerySubtotal += lineTotal
        }
    }

    // Money
    const settings = await getSettings()
    const deliveryFee = grocerySubtotal > 0 && grocerySubtotal < settings.freeDeliveryMin ? settings.deliveryFee : 0
    const commissionAmount = Math.round(chefProfile.ratePerSlot * settings.commissionRate / 100)
    const totalFromCustomer = chefProfile.ratePerSlot + grocerySubtotal + deliveryFee
    const payableToPlatform = commissionAmount + grocerySubtotal + deliveryFee

    const booking = await Booking.create({
        customer: customer._id,
        chef: chefUserId,
        chefProfile: chefProfile._id,
        date,
        slot,
        slotStart,
        slotEnd,
        note,
        address: { city: chefProfile.city, street: bookingStreet },
        chefRate: chefProfile.ratePerSlot,
        commissionRate: settings.commissionRate,
        commissionAmount,
        groceryStore: groceryStore ? groceryStore._id : undefined,
        groceryItems: bookingItems,
        grocerySubtotal,
        deliveryFee,
        totalFromCustomer,
        payableToPlatform,
        expiresAt: new Date(Date.now() + RESPONSE_MINUTES * MINUTE)
    })

    res.status(201).json({
        status: 'success',
        message: `Request sent to ${chefProfile.user.name}. The chef has ${RESPONSE_MINUTES} minutes to respond`,
        booking: {
            id: booking._id,
            chefName: chefProfile.user.name,
            date: booking.date,
            slot: booking.slot,
            status: booking.status,
            expiresAt: booking.expiresAt,
            chefRate: booking.chefRate,
            grocerySubtotal: booking.grocerySubtotal,
            deliveryFee: booking.deliveryFee,
            totalFromCustomer: booking.totalFromCustomer
        }
    })
}

// ---------- Lists ----------

const parseListQuery = (query) => {
    const result = bookingListQuerySchema.safeParse(query)
    if (!result.success) {
        throw httpError(result.error.issues[0].message, 400)
    }
    return result.data
}

export const getMyBookings = async (req, res) => {
    const { status, page, limit } = parseListQuery(req.query)
    await refreshBookingStatuses({ customer: req.user._id })

    const filter = { customer: req.user._id }
    if (status) filter.status = status

    const total = await Booking.countDocuments(filter)
    const bookings = await Booking.find(filter)
        .populate('chef', 'name avatar')
        .select('-payableToPlatform -commissionAmount -commissionRate')
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
    const cancellationWindowMs = CANCEL_DEADLINE_MINUTES * MINUTE
    const customerBookings = bookings.map((booking) => {
        const cancellationDeadline = new Date(booking.slotStart.getTime() - cancellationWindowMs)
        return {
            ...booking.toObject(),
            cancellationAllowed: ['pending', 'confirmed'].includes(booking.status) && booking.slotStart.getTime() - Date.now() >= cancellationWindowMs,
            cancellationDeadline,
            cancellationWindowMinutes: CANCEL_DEADLINE_MINUTES
        }
    })

    res.status(200).json({
        status: 'success',
        bookings: await attachReviewState(customerBookings, req.user._id),
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }
    })
}

export const getMyBookingNotifications = async (req, res) => {
    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
    const bookings = await Booking.find({
        customer: req.user._id,
        status: { $in: ['confirmed', 'completed', 'cancelled', 'disputed'] },
        $or: [
            { respondedAt: { $gte: since } },
            { updatedAt: { $gte: since } }
        ]
    })
        .populate('chef', 'name avatar')
        .select('date slot status respondedAt updatedAt chef cancelledBy cancelReason')
        .sort({ updatedAt: -1, respondedAt: -1 })
        .limit(15)

    res.status(200).json({ status: 'success', notifications: bookings.map((booking) => {
        const isCancelled = booking.status === 'cancelled'
        const isChefCancelled = isCancelled && booking.cancelledBy === 'chef'
        let type = 'booking_accepted'
        let title = 'Chef accepted'
        let message = `${booking.chef?.name || 'Your chef'} accepted your request for ${booking.date} · ${booking.slot}`

        if (isCancelled) {
            type = 'booking_cancelled'
            title = isChefCancelled ? 'Chef cancelled booking' : 'Booking cancelled'
            message = isChefCancelled
                ? `${booking.chef?.name || 'The chef'} cancelled your booking for ${booking.date} · ${booking.slot}${booking.cancelReason ? `: "${booking.cancelReason}"` : '.'}`
                : `Booking for ${booking.date} · ${booking.slot} was cancelled.`
        } else if (booking.status === 'completed') {
            type = 'booking_completed'
            title = 'Booking completed'
            message = `Your booking for ${booking.date} · ${booking.slot} has been marked completed.`
        }

        return {
            bookingId: booking._id,
            type,
            title,
            message,
            chefName: booking.chef?.name || 'Your chef',
            date: booking.date,
            slot: booking.slot,
            respondedAt: booking.respondedAt || booking.updatedAt,
            bookingStatus: booking.status,
            cancelledBy: booking.cancelledBy,
            cancelReason: booking.cancelReason
        }
    }) })
}

export const getChefNotifications = async (req, res) => {
    const chefId = req.user._id
    await refreshBookingStatuses({ chef: chefId })
    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)

    // 1. Pending booking requests (new customer orders)
    const pendingBookings = await Booking.find({
        chef: chefId,
        status: 'pending'
    })
        .populate('customer', 'name phone')
        .select('customer date slot note totalFromCustomer createdAt expiresAt')
        .sort({ createdAt: -1 })
        .limit(15)

    // 2. Grocery status updates (packed, out_for_delivery, delivered_to_chef, return_requested)
    const groceryBookings = await Booking.find({
        chef: chefId,
        groceryStatus: { $in: ['packed', 'out_for_delivery', 'delivered_to_chef', 'return_requested'] },
        updatedAt: { $gte: since }
    })
        .populate('customer', 'name')
        .populate({ path: 'groceryStore', select: 'name city owner', populate: { path: 'owner', select: 'name phone' } })
        .select('customer date slot groceryStatus groceryStore groceryItems grocerySubtotal groceryShippedAt groceryDeliveredAt updatedAt')
        .sort({ updatedAt: -1 })
        .limit(15)

    const notifications = []

    // NEW: Payment due / blocked notification
    // If the chef is blocked, show a prominent alert with a link to the earnings page.
    // If not blocked, don't add anything (chef won't see it until it matters).
    const blocked = await isChefPaymentBlocked(chefId)
    if (blocked) {
        // Get the exact amount owed from the same helper the earnings page uses
        const { payableFilter: filterFn, amountOwed } = await import('../utils/payments.js')
        const payable = await Booking.find(filterFn({ chef: chefId }))
        const totalDue = payable.reduce((sum, b) => sum + amountOwed(b), 0)

        notifications.push({
            id: 'payment_due_blocked',
            type: 'payment_due',
            title: 'Payment overdue – Account paused',
            message: `You owe Chef Haazir ${new Intl.NumberFormat('en-PK', { style: 'currency', currency: 'PKR', maximumFractionDigits: 0 }).format(totalDue)} in platform commission. Pay now to receive new orders.`,
            createdAt: new Date(),
            target: 'earnings',
            actionUrl: '/chef/earnings'
        })
    }

    for (const b of pendingBookings) {
        notifications.push({
            id: `pending_${b._id}`,
            bookingId: b._id,
            type: 'new_order',
            title: 'New Booking Request',
            message: `${b.customer?.name || 'A customer'} sent a booking request for ${b.date} · ${b.slot}`,
            date: b.date,
            slot: b.slot,
            customerName: b.customer?.name || 'Customer',
            totalAmount: b.totalFromCustomer,
            createdAt: b.createdAt,
            target: 'order',
            actionUrl: `/chef/bookings?status=pending&bookingId=${b._id}`
        })
    }

    for (const b of groceryBookings) {
        const isShipped = b.groceryStatus === 'out_for_delivery'
        const isDelivered = b.groceryStatus === 'delivered_to_chef'
        const isPacked = b.groceryStatus === 'packed'
        const isReturn = b.groceryStatus === 'return_requested'

        let title = 'Grocery Update'
        let message = `Grocery status updated to ${b.groceryStatus.replaceAll('_', ' ')}`

        if (isShipped) {
            title = 'Groceries Shipped to You'
            message = `${b.groceryStore?.name || 'The grocery store'} has shipped ingredients for ${b.customer?.name || 'Customer'}'s booking to your address.`
        } else if (isDelivered) {
            title = 'Groceries Delivered'
            message = `Ingredients for ${b.customer?.name || 'Customer'}'s booking have been delivered.`
        } else if (isPacked) {
            title = 'Groceries Packed'
            message = `${b.groceryStore?.name || 'The grocery store'} packed the ingredients for ${b.customer?.name || 'Customer'}'s booking.`
        } else if (isReturn) {
            title = 'Grocery Return Requested'
            message = `Return requested for groceries on ${b.customer?.name || 'Customer'}'s booking.`
        }

        notifications.push({
            id: `grocery_${b._id}_${b.groceryStatus}`,
            bookingId: b._id,
            type: 'grocery_status',
            groceryStatus: b.groceryStatus,
            title,
            message,
            date: b.date,
            slot: b.slot,
            customerName: b.customer?.name || 'Customer',
            storeName: b.groceryStore?.name || 'Grocery store',
            createdAt: b.groceryDeliveredAt || b.groceryShippedAt || b.updatedAt,
            target: 'grocery',
            actionUrl: `/chef/bookings?bookingId=${b._id}&openGrocery=true`
        })
    }

    // Sort newest first
    notifications.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))

    res.status(200).json({ status: 'success', notifications })
}

export const getChefBookings = async (req, res) => {
    const { status, page, limit } = parseListQuery(req.query)
    await refreshBookingStatuses({ chef: req.user._id })

    const filter = { chef: req.user._id }
    if (status) filter.status = status

    const total = await Booking.countDocuments(filter)
    const bookings = await Booking.find(filter)
        .populate('customer', 'name avatar ratingAverage ratingCount')
        // The store delivering this booking's groceries, so the chef can contact it
        .populate({ path: 'groceryStore', select: 'name city owner', populate: { path: 'owner', select: 'name phone' } })
        .sort({ slotStart: 1 })
        .skip((page - 1) * limit)
        .limit(limit)

    // The customer's street address is shared with the chef only after acceptance
    const safeBookings = bookings.map((b) => {
        const booking = b.toObject()
        if (!['confirmed', 'completed', 'disputed'].includes(booking.status)) {
            booking.address = { city: booking.address.city }
        }
        return booking
    })

    res.status(200).json({
        status: 'success',
        bookings: await attachReviewState(safeBookings, req.user._id),
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }
    })
}

// ---------- One booking (customer, chef or admin) ----------

export const getBookingById = async (req, res) => {
    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
        throw httpError('Invalid booking id', 400)
    }

    await refreshBookingStatuses({ _id: id })
    const booking = await Booking.findById(id)
        .populate('customer', 'name phone')
        .populate('chef', 'name phone')
    if (!booking) {
        throw httpError('Booking not found', 404)
    }

    const isCustomer = booking.customer._id.equals(req.user._id)
    const isChef = booking.chef._id.equals(req.user._id)
    const isAdmin = req.user.role === 'admin'
    if (!isCustomer && !isChef && !isAdmin) {
        throw httpError('You can only view your own bookings', 403)
    }

    const result = booking.toObject()
    const contactsVisible = ['confirmed', 'completed', 'disputed'].includes(booking.status)
    if (!contactsVisible && !isAdmin) {
        delete result.customer.phone
        delete result.chef.phone
        if (isChef) result.address = { city: result.address.city }
    }
    if (isCustomer && !isAdmin) {
        delete result.commissionRate
        delete result.commissionAmount
        delete result.payableToPlatform
    }

    res.status(200).json({ status: 'success', booking: result })
}

// ---------- Chef: accept or reject a request ----------

const findChefPendingBooking = async (bookingId, chefId) => {
    if (!mongoose.isValidObjectId(bookingId)) {
        throw httpError('Invalid booking id', 400)
    }
    const booking = await Booking.findById(bookingId)
    if (!booking) {
        throw httpError('Booking not found', 404)
    }
    if (!booking.chef.equals(chefId)) {
        throw httpError('You can only respond to your own booking requests', 403)
    }
    if (booking.status === 'pending' && booking.expiresAt < new Date()) {
        booking.status = 'expired'
        await booking.save()
        throw httpError('This request has expired', 409)
    }
    if (booking.status !== 'pending') {
        throw httpError(`This request is already ${booking.status}`, 409)
    }
    return booking
}

export const acceptBooking = async (req, res) => {
    if (await isChefPaymentBlocked(req.user._id)) {
        throw httpError('Your account is blocked for an overdue payment. Submit a settlement to accept new requests', 403)
    }
    const booking = await findChefPendingBooking(req.params.id, req.user._id)

    booking.status = 'confirmed'
    booking.slotLocked = true
    booking.respondedAt = new Date()
    if (booking.groceryItems.length > 0) {
        booking.groceryStatus = 'ordered'
    }

    try {
        await booking.save()
    } catch (err) {
        // The unique index blocked a second confirmed booking for the same slot
        if (err.code === 11000) {
            throw httpError('You have already accepted another booking for this slot', 409)
        }
        throw err
    }

    // All other pending requests for this chef and slot are rejected automatically
    const autoRejected = await Booking.updateMany(
        { chef: booking.chef, date: booking.date, slot: booking.slot, status: 'pending', _id: { $ne: booking._id } },
        { status: 'rejected', respondedAt: new Date(), cancelReason: 'The chef accepted another request for this slot' }
    )

    res.status(200).json({
        status: 'success',
        message: 'Booking confirmed',
        autoRejectedRequests: autoRejected.modifiedCount
    })
}

export const rejectBooking = async (req, res) => {
    const booking = await findChefPendingBooking(req.params.id, req.user._id)

    booking.status = 'rejected'
    booking.respondedAt = new Date()
    await booking.save()

    res.status(200).json({ status: 'success', message: 'Booking request rejected' })
}

// ---------- Public: which slots of a chef are free on a date ----------

export const getChefAvailability = async (req, res) => {
    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
        throw httpError('Invalid chef id', 400)
    }
    const result = availabilityQuerySchema.safeParse(req.query)
    if (!result.success) {
        throw httpError(result.error.issues[0].message, 400)
    }
    const { date } = result.data

    // If this is the chef viewing their own profile, use a relaxed lookup
    // (req.user is set by softProtect on the route)
    const isOwnProfile = req.user && req.user.role === 'chef'
    let chefProfile = null

    if (isOwnProfile) {
        chefProfile = await ChefProfile.findOne({ _id: id, user: req.user._id }).populate('user', 'name status')
    }
    // Otherwise (guest/customer/other chef/admin), fall back to the strict public lookup
    if (!chefProfile) {
        chefProfile = await findBookableChef(id)
    }

    const unavailableSlots = new Set(chefProfile.unavailableSlots.filter((entry) => entry.date === date).map((entry) => entry.slot))
    const lockedBookings = await Booking.find({ chef: chefProfile.user._id, date, slotLocked: true }).select('slot')
    const lockedSlots = lockedBookings.map((b) => b.slot)
    const lastBookableDate = addDays(todayInPakistan(), MAX_DAYS_AHEAD)

    const slots = SLOTS.map((slot) => {
        const { slotStart } = getSlotTimes(date, slot)
        let status = 'available'
        if (unavailableSlots.has(slot)) status = 'chef_unavailable'
        else if (lockedSlots.includes(slot)) status = 'booked'
        else if (slotStart.getTime() - Date.now() < BOOKING_WINDOW_HOURS * HOUR) status = 'too_late'
        else if (date > lastBookableDate) status = 'too_far'
        return { slot, status }
    })

    res.status(200).json({ status: 'success', date, slots })
}

// ---------- Cancel, complete, grocery return ----------

export const cancelBooking = async (req, res) => {
    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
        throw httpError('Invalid booking id', 400)
    }

    await refreshBookingStatuses({ _id: id })
    const booking = await Booking.findById(id)
    if (!booking) {
        throw httpError('Booking not found', 404)
    }

    const role = req.user.role
    const isCustomer = booking.customer.equals(req.user._id)
    const isChef = booking.chef.equals(req.user._id)
    if (role !== 'admin' && !isCustomer && !isChef) {
        throw httpError('You can only cancel your own bookings', 403)
    }

    if (!['pending', 'confirmed'].includes(booking.status)) {
        throw httpError(`A ${booking.status} booking cannot be cancelled`, 409)
    }

    const now = Date.now()
    if (role === 'admin') {
        if (booking.slotEnd.getTime() <= now) {
            throw httpError('This slot has already ended', 400)
        }
    } else if (booking.slotStart.getTime() - now < CANCEL_DEADLINE_MINUTES * MINUTE) {
        throw httpError('Bookings can only be cancelled until 1.5 hours before the slot', 400)
    }

    booking.status = 'cancelled'
    booking.slotLocked = false
    booking.cancelledBy = role === 'admin' ? 'admin' : isChef ? 'chef' : 'user'
    booking.cancelReason = req.body.reason
    booking.respondedAt = new Date()
    // Groceries not yet with the chef are simply cancelled; delivered ones need a return
    if (['ordered', 'packed', 'out_for_delivery'].includes(booking.groceryStatus)) {
        booking.groceryStatus = 'cancelled'
    }
    await booking.save()

    res.status(200).json({
        status: 'success',
        message: 'Booking cancelled',
        groceryStatus: booking.groceryStatus,
        groceryReturnNeeded: booking.groceryStatus === 'delivered_to_chef'
    })
}

export const completeBooking = async (req, res) => {
    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
        throw httpError('Invalid booking id', 400)
    }

    const booking = await Booking.findById(id)
    if (!booking) {
        throw httpError('Booking not found', 404)
    }
    if (!booking.chef.equals(req.user._id)) {
        throw httpError('You can only complete your own bookings', 403)
    }
    if (booking.status !== 'confirmed') {
        throw httpError(`Only confirmed bookings can be completed (this one is ${booking.status})`, 409)
    }
    if (booking.slotEnd.getTime() > Date.now()) {
        throw httpError('You can mark the booking completed only after the slot ends', 400)
    }

    booking.status = 'completed'
    booking.completedAt = new Date()
    await booking.save()

    res.status(200).json({
        status: 'success',
        message: 'Booking marked as completed',
        finances: {
            chefFee: booking.chefRate,
            commission: booking.commissionAmount,
            groceries: booking.grocerySubtotal,
            delivery: booking.deliveryFee,
            totalDueToPlatform: booking.payableToPlatform,
            chefKeeps: booking.chefRate - booking.commissionAmount
        }
    })
}

export const requestGroceryReturn = async (req, res) => {
    const { id } = req.params
    if (!mongoose.isValidObjectId(id)) {
        throw httpError('Invalid booking id', 400)
    }

    const booking = await Booking.findById(id)
    if (!booking) {
        throw httpError('Booking not found', 404)
    }
    if (!booking.chef.equals(req.user._id)) {
        throw httpError('You can only return groceries of your own bookings', 403)
    }
    if (booking.status !== 'cancelled' || booking.groceryStatus !== 'delivered_to_chef') {
        throw httpError('A return is only for cancelled bookings whose groceries were delivered to you', 400)
    }

    booking.groceryStatus = 'return_requested'
    await booking.save()

    res.status(200).json({ status: 'success', message: 'Return requested. Please send the groceries back to the store' })
}