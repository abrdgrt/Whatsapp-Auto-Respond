// Generates simple PNG icons for the extension
// Run: node generate-icons.js

const fs = require('fs');
const path = require('path');

// Minimal valid PNG generator (solid color square with a lightning bolt pattern)
// This creates proper PNG files without any dependencies

function createPNG(width, height, r, g, b) {
    // PNG signature
    const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

    // IHDR chunk
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 2; // color type (RGB)
    ihdr[10] = 0; // compression
    ihdr[11] = 0; // filter
    ihdr[12] = 0; // interlace

    // Create image data (each row: filter byte + RGB pixels)
    const rowSize = 1 + width * 3;
    const rawData = Buffer.alloc(rowSize * height);

    for (let y = 0; y < height; y++) {
        const rowOffset = y * rowSize;
        rawData[rowOffset] = 0; // no filter

        for (let x = 0; x < width; x++) {
            const px = rowOffset + 1 + x * 3;

            // Background: dark navy #0d1117
            let pr = 13, pg = 17, pb = 23;

            // Draw a lightning bolt shape in the center
            const cx = width / 2;
            const cy = height / 2;
            const scale = width / 128;

            // Lightning bolt coordinates (normalized to 128x128)
            const nx = (x - cx) / scale;
            const ny = (y - cy) / scale;

            // Simple lightning bolt shape
            const inBolt = isInLightningBolt(nx, ny);
            // Circular background
            const dist = Math.sqrt(nx * nx + ny * ny);
            const inCircle = dist < 48;

            if (inBolt) {
                pr = 233; pg = 69; pb = 96; // Accent #e94560
            } else if (inCircle) {
                pr = 26; pg = 32; pb = 50; // Slightly lighter bg
            }

            // Round corners
            const cornerDist = Math.sqrt(
                Math.pow(Math.max(0, Math.abs(x - cx) - cx + width * 0.15), 2) +
                Math.pow(Math.max(0, Math.abs(y - cy) - cy + height * 0.15), 2)
            );
            if (cornerDist > width * 0.05) {
                pr = 0; pg = 0; pb = 0;
            }

            rawData[px] = pr;
            rawData[px + 1] = pg;
            rawData[px + 2] = pb;
        }
    }

    // Compress with zlib
    const zlib = require('zlib');
    const compressed = zlib.deflateSync(rawData);

    // Build chunks
    const ihdrChunk = makeChunk('IHDR', ihdr);
    const idatChunk = makeChunk('IDAT', compressed);
    const iendChunk = makeChunk('IEND', Buffer.alloc(0));

    return Buffer.concat([signature, ihdrChunk, idatChunk, iendChunk]);
}

function isInLightningBolt(x, y) {
    // Simple lightning bolt shape using line segments
    // Top to middle-right
    if (y >= -35 && y < -5) {
        const t = (y + 35) / 30;
        const leftEdge = -12 + t * 12;
        const rightEdge = -4 + t * 18;
        if (x >= leftEdge && x <= rightEdge) return true;
    }
    // Middle bar (wider)
    if (y >= -8 && y < 2) {
        if (x >= -18 && x <= 18) return true;
    }
    // Middle to bottom-left
    if (y >= 2 && y < 35) {
        const t = (y - 2) / 33;
        const leftEdge = -14 + t * 8;
        const rightEdge = 8 - t * 16;
        if (x >= leftEdge && x <= rightEdge) return true;
    }
    return false;
}

function makeChunk(type, data) {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);

    const typeBuffer = Buffer.from(type);
    const crcData = Buffer.concat([typeBuffer, data]);

    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(crcData));

    return Buffer.concat([length, typeBuffer, data, crc]);
}

function crc32(buf) {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) {
        crc ^= buf[i];
        for (let j = 0; j < 8; j++) {
            crc = (crc >>> 1) ^ (crc & 1 ? 0xEDB88320 : 0);
        }
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
}

// Generate icons
const iconsDir = path.join(__dirname, 'icons');
if (!fs.existsSync(iconsDir)) {
    fs.mkdirSync(iconsDir);
}

const sizes = [16, 48, 128];
for (const size of sizes) {
    const png = createPNG(size, size, 233, 69, 96);
    const filePath = path.join(iconsDir, `icon${size}.png`);
    fs.writeFileSync(filePath, png);
    console.log(`Created ${filePath} (${png.length} bytes)`);
}

console.log('Done! Icons generated.');
