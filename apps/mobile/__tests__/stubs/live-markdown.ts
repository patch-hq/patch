// The live-markdown input is native on Android: its parser runs on the UI thread and its spans
// are drawn natively. In tests it is the plain input, so `parser` and `markdownStyle` show up as
// its props and tests call the parser directly.
export { TextInput as default } from 'react-native';
