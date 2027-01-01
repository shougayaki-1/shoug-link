// The SDK's unused stdio decoder declaration refers to Node's Buffer type.
// Workers types already declare the Buffer value; the HTTP Worker does not
// use Node transports. Its byte input is represented by Uint8Array.
type Buffer = Uint8Array;
