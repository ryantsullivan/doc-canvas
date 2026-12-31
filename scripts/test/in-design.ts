import { fileURLToPath } from 'node:url';

// The design system's tests find its files from its own folder, as they do in its repository.
process.chdir(fileURLToPath(new URL('../../vendor/canvas-design', import.meta.url)));
