import multer from 'multer'

export const MAX_PHOTO_BYTES = 2 * 1024 * 1024 // 2 MB
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp']

// Files stay in memory (req.file.buffer). utils/imageStorage.js decides where they are saved,
// so moving to Cloudinary later only changes that one file.
const uploader = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_PHOTO_BYTES, files: 1 },
    fileFilter: (req, file, cb) => {
        if (!ALLOWED_TYPES.includes(file.mimetype)) {
            const error = new Error('Only JPG, PNG or WebP photos are allowed')
            error.statusCode = 400
            return cb(error)
        }
        cb(null, true)
    }
})

// The browser's mimetype can be faked, so check the file's first bytes too
const detectImageType = (buffer) => {
    if (!buffer || buffer.length < 12) return null
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg'
    if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png'
    if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp'
    return null
}

// Accepts one image in the form field "photo" and turns multer errors into normal 400 errors
export const uploadPhoto = (req, res, next) => {
    uploader.single('photo')(req, res, (err) => {
        if (err) {
            const error = new Error(err.code === 'LIMIT_FILE_SIZE'
                ? 'Photo must be 2 MB or smaller'
                : err.code === 'LIMIT_UNEXPECTED_FILE'
                    ? 'Send one photo in the "photo" field'
                    : err.message)
            error.statusCode = 400
            return next(error)
        }
        if (!req.file) {
            const error = new Error('Please choose a photo to upload')
            error.statusCode = 400
            return next(error)
        }
        const ext = detectImageType(req.file.buffer)
        if (!ext) {
            const error = new Error('This file is not a valid JPG, PNG or WebP image')
            error.statusCode = 400
            return next(error)
        }
        req.file.ext = ext
        next()
    })
}
