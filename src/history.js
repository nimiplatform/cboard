import { createHashHistory } from 'history';

// Always use hash history so client routing (/board/:id, /settings) works
// identically on Nimi Desktop managed-web, Vite dev, and Hosted Web subpaths
// while keeping relative ./symbols/... asset URLs valid.
const history = createHashHistory();
export default history;
