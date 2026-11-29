// Every host test runs as an account whose time zone is London, the way a real
// host does once its first settings snapshot has arrived. A test of what
// happens with no zone sets it back to '' itself.
import { setAccountTimeZone } from '../src/accountTime.js';

setAccountTimeZone('Europe/London');
