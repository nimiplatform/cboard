// External Google Analytics middleware is disabled for Nimi offline privacy.
const gaMiddleware = () => (next) => (action) => next(action);

export default gaMiddleware;
