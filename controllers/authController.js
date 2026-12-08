import bcrypt from 'bcrypt'
import { saveImage, deleteImage } from '../utils/imageStorage.js'
import User from '../models/User.js'
import { cookieOptions, ACCESS_COOKIE_MAX_AGE, REFRESH_COOKIE_MAX_AGE } from '../utils/cookies.js'
import ChefProfile from '../models/ChefProfile.js'
import jwt from 'jsonwebtoken'
import dotenv from 'dotenv'
import crypto from 'crypto'
dotenv.config()

export const registerUser = async (req, res) => {
    const { name, email, password, phone, city, address} = req.body
    const existingUser = await User.findOne({ email: email.trim().toLowerCase() })
    if (existingUser) {
        const error = new Error('User already exists')
        error.statusCode = 409
        throw error
    }
    const hashedPassword = await bcrypt.hash(password, 12)
    const user = await User.create({
        name,
        email,
        password: hashedPassword,
        phone,
        city,
        address,
        role : 'user'
    })
    res.status(201).json({ status: 'success', message: 'User registered successfully', user: { id: user._id, name: user.name, email: user.email, role: user.role, city: user.city, avatar: user.avatar || null } })
}
export const login = async (req, res) => {
    const { email, password } = req.body
    
    const user = await User.findOne({ email: email.trim().toLowerCase() }).select('+password')
    if (!user) {
        const error = new Error('Invalid email or password')
        error.statusCode = 401
        throw error
    }
    const isMatch = await bcrypt.compare(password, user.password)
    if (!isMatch) {
        const error = new Error('Invalid email or password')
        error.statusCode = 401
        throw error
    }
    if (user.status === 'suspended') {
        const error = new Error(`Your account has been suspended.`)
        error.statusCode = 403
        throw error
    }
    const accessToken = jwt.sign({ id: user._id, role: user.role }, process.env.ACCESS_TOKEN_SECRET, { expiresIn: '15m' })
    const refreshToken = jwt.sign({ id: user._id }, process.env.REFRESH_TOKEN_SECRET, { expiresIn: '7d' })
    user.refreshToken = crypto.createHash('sha256').update(refreshToken).digest('hex')
    await user.save()

    const isProduction = process.env.NODE_ENV === 'production'

    res.cookie('accessToken', accessToken, { ...cookieOptions(), maxAge: ACCESS_COOKIE_MAX_AGE })

    res.cookie('refreshToken', refreshToken, { ...cookieOptions(), maxAge: REFRESH_COOKIE_MAX_AGE })


    res.status(200).json({ status: 'success', message: 'Login successful', user: { id: user._id, name: user.name, email: user.email, role: user.role, city: user.city, address: user.address, phone: user.phone, avatar: user.avatar || null } })
}
export const refresh = async (req, res) => {
    const refreshToken = req.cookies.refreshToken
    if (!refreshToken) {
        const error = new Error('Please log in again')
        error.statusCode = 401
        throw error
    }
    let decoded
    try {
        decoded = jwt.verify(refreshToken, process.env.REFRESH_TOKEN_SECRET)
    } catch (err) {
        const error = new Error("Session expired. Please log in again")
        error.statusCode = 401
        throw error
    }
    const user = await User.findById(decoded.id).select('+refreshToken')
    const hashedToken = crypto.createHash('sha256').update(refreshToken).digest('hex')
    if (!user || user.refreshToken !== hashedToken) {
        const error = new Error('Session expired. Please log in again')
        error.statusCode = 401
        throw error
    }
    if (user.status === 'suspended') {
        const error = new Error(`Your account has been suspended.`)
        error.statusCode = 403
        throw error
    }
    const accessToken = jwt.sign({ id: user._id, role: user.role }, process.env.ACCESS_TOKEN_SECRET, { expiresIn: '15m' })
    res.cookie('accessToken', accessToken, { ...cookieOptions(), maxAge: ACCESS_COOKIE_MAX_AGE })
    res.status(200).json({ status: 'success', message: 'Access token refreshed successfully' })
}
export const logout = async (req, res) => {
    const refreshToken = req.cookies.refreshToken
    if (refreshToken) {
        const hashedToken = crypto.createHash('sha256').update(refreshToken).digest('hex')
        await User.findOneAndUpdate({ refreshToken: hashedToken }, { refreshToken: null })
    }
        res.clearCookie('accessToken', cookieOptions())
    res.clearCookie('refreshToken', cookieOptions())
    res.status(200).json({ status: 'success', message: 'Logged out successfully' })
}
export const getMe = async (req, res) => {
    res.status(200).json({ status: 'success', user: { id: req.user._id, name: req.user.name, email: req.user.email, role: req.user.role, city: req.user.city, address: req.user.address, phone: req.user.phone, avatar: req.user.avatar || null } })
}

export const updateMe = async (req, res) => {
    const { name, phone, city, address } = req.body
    const user = req.user

    if ((city || address) && user.role !== 'user') {
        const error = new Error(user.role === 'chef'
            ? 'Chefs change city and address in their chef profile'
            : 'City and address can only be changed here by customers')
        error.statusCode = 400
        throw error
    }

    // A chef's phone is verified by OTP, so changing it needs a new verification
    let phoneNeedsVerification = false
    if (phone && phone !== user.phone && user.role === 'chef') {
        await ChefProfile.updateOne({ user: user._id }, { phoneVerified: false })
        phoneNeedsVerification = true
    }

    if (name) user.name = name
    if (phone) user.phone = phone
    if (city) user.city = city
    if (address) user.address = address
    await user.save()

    res.status(200).json({
        status: 'success',
        message: phoneNeedsVerification
            ? 'Profile updated. Your new phone number must be verified again by OTP'
            : 'Profile updated',
        user: { id: user._id, name: user.name, email: user.email, role: user.role, city: user.city, address: user.address, phone: user.phone, avatar: user.avatar || null }
    })
}
// ... existing imports and code ...

export const updateMyPassword = async (req, res) => {
    const { currentPassword, newPassword } = req.body
    const user = await User.findById(req.user._id).select('+password')
    
    if (!user) {
        const error = new Error('User not found')
        error.statusCode = 404
        throw error
    }

    const isMatch = await bcrypt.compare(currentPassword, user.password)
    if (!isMatch) {
        const error = new Error('Incorrect current password')
        error.statusCode = 401
        throw error
    }

    user.password = await bcrypt.hash(newPassword, 12)
    await user.save()

    res.status(200).json({
        status: 'success',
        message: 'Password updated successfully'
    })
}

// Customer or chef uploads a profile photo (form field "photo", checked by middleware/upload.js)
export const uploadMyPhoto = async (req, res) => {
    const user = req.user
    const oldAvatar = user.avatar
    user.avatar = await saveImage(req, 'avatars')
    await user.save()
    await deleteImage(oldAvatar)
    res.status(200).json({ status: 'success', message: 'Photo updated', avatar: user.avatar })
}

export const deleteMyPhoto = async (req, res) => {
    const user = req.user
    const oldAvatar = user.avatar
    user.avatar = null
    await user.save()
    await deleteImage(oldAvatar)
    res.status(200).json({ status: 'success', message: 'Photo removed', avatar: null })
}
