package main

/*
#include <stdint.h>
#include <stdlib.h>

typedef struct {
	void* ptr;
	size_t len;
} xinugate_buffer;

typedef int (*xinugate_host_call_fn)(void*, const char*, const uint8_t*, size_t, xinugate_buffer*);
typedef void (*xinugate_host_free_fn)(void*, size_t);

typedef struct {
	uint32_t abi_version;
	void* host_ctx;
	xinugate_host_call_fn call;
	xinugate_host_free_fn free_buffer;
} xinugate_host_api;

typedef int (*xinugate_plugin_call_fn)(char*, uint8_t*, size_t, xinugate_buffer*);
typedef void (*xinugate_plugin_free_fn)(void*, size_t);
typedef void (*xinugate_plugin_shutdown_fn)(void);

typedef struct {
	uint32_t abi_version;
	xinugate_plugin_call_fn call;
	xinugate_plugin_free_fn free_buffer;
	xinugate_plugin_shutdown_fn shutdown;
} xinugate_plugin_api;

extern int xinugatePluginCall(char*, uint8_t*, size_t, xinugate_buffer*);
extern void xinugatePluginFree(void*, size_t);
extern void xinugatePluginShutdown(void);

// Keep side-effecting constructors and mutable C state in hooks.c so cgo
// does not duplicate static definitions into both _cgo_export.c and main.cgo2.c.
extern const char* xinugateTestMarker(void);
extern int xinugateTestFailInit(void);
extern void xinugateTestStoreHost(const void* host);
extern void xinugateTestOnShutdown(void);
*/
import "C"

import (
	"strconv"
	"sync/atomic"
	"unsafe"
)

var shutdownCalls atomic.Int64

var failInit = C.xinugateTestFailInit() != 0

//export xinugate_plugin_init
func xinugate_plugin_init(host *C.xinugate_host_api, plugin *C.xinugate_plugin_api) C.int {
	if plugin == nil {
		return 1
	}
	C.xinugateTestStoreHost(unsafe.Pointer(host))
	if failInit {
		return 7
	}
	plugin.abi_version = 1
	plugin.call = C.xinugate_plugin_call_fn(C.xinugatePluginCall)
	plugin.free_buffer = C.xinugate_plugin_free_fn(C.xinugatePluginFree)
	plugin.shutdown = C.xinugate_plugin_shutdown_fn(C.xinugatePluginShutdown)
	return 0
}

//export xinugatePluginCall
func xinugatePluginCall(method *C.char, request *C.uint8_t, requestLen C.size_t, response *C.xinugate_buffer) C.int {
	if response == nil {
		return 1
	}
	response.ptr = nil
	response.len = 0
	var body []byte
	if method != nil && C.GoString(method) == "test.shutdown_calls" {
		body = []byte(strconv.FormatInt(shutdownCalls.Load(), 10))
	} else {
		body = []byte(C.GoString(C.xinugateTestMarker()))
	}
	ptr := C.CBytes(body)
	if ptr == nil {
		return 1
	}
	response.ptr = ptr
	response.len = C.size_t(len(body))
	_ = request
	_ = requestLen
	return 0
}

//export xinugatePluginFree
func xinugatePluginFree(ptr unsafe.Pointer, _ C.size_t) {
	if ptr != nil {
		C.free(ptr)
	}
}

//export xinugatePluginShutdown
func xinugatePluginShutdown() {
	shutdownCalls.Add(1)
	C.xinugateTestOnShutdown()
}

func main() {}
