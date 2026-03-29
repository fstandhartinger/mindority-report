import * as https from 'https';

const IMAGE_MODEL = 'gemini-3-pro-image-preview';
const API_BASE = 'generativelanguage.googleapis.com';

export class GeminiImageClient {
  private apiKey: string;

  constructor(apiKey: string) {
    this.apiKey = apiKey;
  }

  async generateImage(prompt: string): Promise<string> {
    const enhancedPrompt = `Create a high-end futuristic infographic for a code intelligence interface: ${prompt}.
Style: cinematic sci-fi control room, dark graphite background, luminous cyan and silver accents, crisp typography,
clean panel composition, strong visual hierarchy, sparse but meaningful icons, no clutter, no cartoon look.
Make every label highly legible and compositionally balanced.`;

    const body = JSON.stringify({
      contents: [{ parts: [{ text: enhancedPrompt }] }],
      generationConfig: {
        responseModalities: ['IMAGE', 'TEXT'],
        imageConfig: {
          aspectRatio: '16:9',
          imageSize: '2K',
        },
      },
    });

    return new Promise((resolve, reject) => {
      const options = {
        hostname: API_BASE,
        path: `/v1beta/models/${IMAGE_MODEL}:generateContent?key=${this.apiKey}`,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
      };

      const req = https.request(options, (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          try {
            const response = JSON.parse(data);
            if (response.error) {
              reject(new Error(response.error.message));
              return;
            }
            const parts = response.candidates?.[0]?.content?.parts;
            if (!parts) {
              reject(new Error('No response parts'));
              return;
            }
            for (const part of parts) {
              if (part.inlineData) {
                resolve(part.inlineData.data);
                return;
              }
            }
            reject(new Error('No image in response'));
          } catch (e: any) {
            reject(new Error(`Failed to parse response: ${e.message}`));
          }
        });
      });

      req.on('error', (e) => reject(new Error(`Request failed: ${e.message}`)));
      req.write(body);
      req.end();
    });
  }
}
