cmake_minimum_required(VERSION 3.16)
project(xinugate_management_api_c C)

add_library(xinugate_management_api_c SHARED src/plugin.c)
set_target_properties(xinugate_management_api_c PROPERTIES
    OUTPUT_NAME "management-api-c"
    PREFIX ""
)
