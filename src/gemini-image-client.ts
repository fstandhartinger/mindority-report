import * as https from 'https';
import { log } from './logger';

const API_HOST = 'generativelanguage.googleapis.com';
const REQUEST_TIMEOUT_MS = 90_000;

export class GeminiImageClient {
  private apiKey: string;
  private model: string;

  constructor(apiKey: string, model: string) {
    this.apiKey = apiKey;
    this.model = model;
  }

  update(apiKey: string, model: string): void {
    this.apiKey = apiKey;
    this.model = model;
  }

  async generateImage(prompt: string): Promise<string> {
    const enhanced = `Create a high-end futuristic infographic for a code intelligence interface: ${prompt}.
Style: cinematic sci-fi control room, dark graphite background, luminous cyan and silver accents, crisp typography,
clean panel composition, strong visual hierarchy, sparse but meaningful icons, no clutter, no cartoon look.
Every label must be highly legible and the composition balanced.`;

    const body = JSON.stringify({
      contents: [{ parts: [{ text: enhanced }] }],
      generationConfig: {
        responseModalities: ['IMAGE', 'TEXT'],
        imageConfig: { aspectRatio: '16:9', imageSize: '2K' },
      },
    });

    return new Promise<string>((resolve, reject) => {
      const request = https.request(
        {
          hostname: API_HOST,
          path: `/v1beta/models/${this.model}:generateContent?key=${encodeURIComponent(this.apiKey)}`,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
          },
          timeout: REQUEST_TIMEOUT_MS,
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk) => chunks.push(chunk));
          response.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf-8');
            let parsed: any;
            try {
              parsed = JSON.parse(raw);
            } catch {
              reject(new Error(`Image API returned a non-JSON response (HTTP ${response.statusCode})`));
              return;
            }
            if (parsed.error) {
              reject(new Error(parsed.error.message || `Image API error (HTTP ${response.statusCode})`));
              return;
            }
            const parts = parsed.candidates?.[0]?.content?.parts;
            const image = parts?.find((part: any) => part.inlineData?.data);
            if (!image) {
              log('image', 'Image API returned no image part', { keys: Object.keys(parsed) });
              reject(new Error('The image model returned no image.'));
              return;
            }
            resolve(image.inlineData.data);
          });
        }
      );

      request.on('timeout', () => {
        request.destroy(new Error('Image generation timed out.'));
      });
      request.on('error', (error) => reject(new Error(`Image request failed: ${error.message}`)));
      request.write(body);
      request.end();
    });
  }
}
