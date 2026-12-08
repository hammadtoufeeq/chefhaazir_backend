import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'

// Where uploaded photos are kept for now: the local "uploads" folder, served at /uploads.
// This works on a normal server and in local development. Vercel's disk is read-only,
// so photo uploads there need Cloudinary: replace saveImage/deleteImage with Cloudinary calls
// and nothing else has to change.
export const UPLOAD_ROOT = path.resolve('uploads')

const publicBaseUrl = (req) => (process.env.SERVER_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '')

// Saves req.file (checked by middleware/upload.js) and returns its public URL
export const saveImage = async (req, folder) => {
    if (process.env.VERCEL) {
        const error = new Error('Photo uploads are not set up on this server yet')
        error.statusCode = 503
        throw error
    }
    const fileName = `${req.user._id}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${req.file.ext}`
    const dir = path.join(UPLOAD_ROOT, folder)
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, fileName), req.file.buffer)
    return `${publicBaseUrl(req)}/uploads/${folder}/${fileName}`
}

// Removes a photo saved by saveImage. Ignores URLs it did not create.
export const deleteImage = async (url) => {
    if (!url) return
    const match = url.match(/\/uploads\/([a-z]+)\/([\w.-]+)$/)
    if (!match) return
    await fs.rm(path.join(UPLOAD_ROOT, match[1], match[2]), { force: true }).catch(() => {})
}
