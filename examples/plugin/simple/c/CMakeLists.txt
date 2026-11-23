cmake_minimum_required(VERSION 3.16)
project(xinugate_simple_c C)

add_library(xinugate_simple_c SHARED src/plugin.c)
set_target_properties(xinugate_simple_c PROPERTIES
    OUTPUT_NAME "simple-c"
    PREFIX ""
)
